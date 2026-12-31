import { zstdDecompressSync } from "node:zlib";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, open, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { encodePointer } from "../dist/core/transport.js";
import { exact as parquetExact } from "static-db-builder/engine/parquet";
import { exact } from "static-db-builder/engine/sstable";
import { objectStorage } from "static-db-builder/host/object-storage";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { parquet } from "static-db-builder/source/parquet";

const root = fileURLToPath(new URL("..", import.meta.url));

async function setup(t, select) {
  const dir = await mkdtemp(join(tmpdir(), "sdb-sstable-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "node_modules"));
  await symlink(root, join(dir, "node_modules/static-db-builder"));
  await writeFile(join(dir, "package.json"), '{"type":"module"}');
  const file = join(dir, "rows.parquet");
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    await db.run(`copy (${select}) to '${file}' (format parquet)`);
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  const outDir = join(dir, "public");
  const output = join(dir, "sdb.generated.ts");
  const build = (items, host = objectStorage(), limits) =>
    buildProject({ source: parquet({ items: file }), host: { ...host, directory: join(outDir, "data") }, output, indexes: { items }, limits, check: false });
  async function connect(reads = []) {
    const { search } = await import(pathToFileURL(output).href);
    // sdb deploy puts the same files under builds/<revision>/ and writes the pointer.
    const local = (path) => join(outDir, path.replace(/^builds\/[^/]+\//, ""));
    const io = {
      async files(path) {
        reads.push([path]);
        if (path.startsWith("current/")) {
          const manifest = JSON.parse(await readFile(join(outDir, "data/manifest.json"), "utf8"));
          return encodePointer({ ...manifest, preload: {} }).buffer;
        }
        const body = await readFile(local(path)).catch(() => null);
        return body && new Uint8Array(body).buffer;
      },
      async range(path, offset, length) {
        reads.push([path, offset, length]);
        const handle = await open(local(path), "r");
        try {
          const data = new Uint8Array(length);
          const { bytesRead } = await handle.read(data, 0, length, offset);
          return data.slice(0, bytesRead).buffer;
        } finally {
          await handle.close();
        }
      },
    };
    return { search, io, db: await createClient(search, io) };
  }
  return { build, connect, outDir };
}

const sorted = (rows) =>
  rows.map((row) => JSON.stringify(row, (_, v) => (typeof v === "bigint" ? `${v}n` : v))).sort();

test("returns the same rows as the Parquet engine for every key type", async (t) => {
  // One name fills several blocks. md5 keeps the rows from compressing well.
  const { build, connect } = await setup(
    t,
    `select i::int - 5 as id,
       case when i < 3000 then 'many' when i % 5 = 0 then '𠮷' || i
         when i % 5 = 1 then 'ａ' || i when i % 5 = 2 then '"' || i else 'n' || i end as name,
       (case when i % 2 = 0 then 1 else -1 end) * (9007199254740993 + i) as big,
       md5(i::varchar) || md5((i * 7)::varchar) as noise,
       case when i % 3 = 0 then null else i / 7 end as rate, i % 2 = 0 as flag,
       date '1960-02-29' + i::int as day, timestamp '2026-01-01 00:00:00.123' + to_seconds(i) as at,
       case when i % 4 = 0 then null else [i::bigint + 9007199254740993, null] end as codes
     from range(12000) r(i) order by hash(i)`,
  );
  await build({
    byId: exact("id"),
    byName: exact("name"),
    byBig: exact("big"),
    idParquet: parquetExact("id"),
    nameParquet: parquetExact("name"),
    bigParquet: parquetExact("big"),
  });
  const { db } = await connect();
  const { items } = db;
  const same = async (search, key) => {
    const rows = await items["by" + search](key);
    assert.deepEqual(sorted(rows), sorted(await items[search.toLowerCase() + "Parquet"](key)));
    return rows;
  };
  assert.equal((await same("Name", "many")).length, 3000);
  for (let i = 0; i < 12000; i += 389) {
    const [row] = await same("Id", i - 5);
    assert.ok(row.at instanceof Date && row.day instanceof Date);
    assert.ok((await same("Name", row.name)).length);
    assert.equal((await same("Big", row.big)).length, 1);
  }
  for (const name of ["", "a", "zzz", "\u{10ffff}", "𠮷", "many "])
    assert.deepEqual(await same("Name", name), []);
  for (const id of [-6, 11995, Number.MAX_SAFE_INTEGER]) assert.deepEqual(await same("Id", id), []);
  assert.deepEqual(await items.byBig(0n), []);
  const wanted = { Id: [-5, 100, 100, 101, 5000, 11995], Name: ["many", "n4", "none", '"7'], Big: [0n, 9007199254740993n] };
  for (const [search, keys] of Object.entries(wanted)) {
    const rows = await items["by" + search].many(keys);
    const single = await Promise.all([...new Set(keys)].map(items["by" + search]));
    assert.deepEqual(sorted(rows), sorted(single.flat()));
    assert.ok(rows.length);
    assert.deepEqual(sorted(await items[search.toLowerCase() + "Parquet"].many(keys)), sorted(rows));
    assert.deepEqual(await items["by" + search].many([]), []);
    assert.deepEqual(await items[search.toLowerCase() + "Parquet"].many([]), []);
  }
  await assert.rejects(items.byId.many([1, "1"]), /id expects an integer/);
  await assert.rejects(items.byId("1"), /id expects an integer/);
  await assert.rejects(items.byId(1.5), /id expects an integer/);
  await assert.rejects(items.byBig(1), /big expects a bigint/);
  await assert.rejects(items.byBig(2n ** 64n), /fits in 64 bits/);
  await assert.rejects(items.byId(1, { limit: 1 }), /unknown search option limit/);
});

test("loads the index once, then reads one range within the limit for each key", async (t) => {
  const { build, connect, outDir } = await setup(
    t,
    `select 'k' || i as id, md5(i::varchar) || md5((i * 7)::varchar) || md5((i * 11)::varchar) as noise
     from range(20000) r(i)`,
  );
  await build({ byId: exact("id") });
  const written = await readdir(outDir, { recursive: true });
  assert.equal(written.filter((path) => path.endsWith(".sst")).length, 1);
  const reads = [];
  const ranges = [];
  const { db } = await connect(reads);
  reads.length = 0;
  await Promise.all([db.items.byId("k1"), db.items.byId("k19999")]);
  assert.equal(reads.filter(([path]) => path.endsWith("index.zst")).length, 1);
  for (let i = 0; i < 20000; i += 997) {
    // A new client has no blocks yet.
    const { db } = await connect(reads);
    reads.length = 0;
    assert.deepEqual((await db.items.byId("k" + i)).map((row) => row.id), ["k" + i]);
    assert.equal(reads.filter(([path]) => path.endsWith("data.sst")).length, 1);
    ranges.push(...reads.filter(([path]) => path.endsWith("data.sst")));
  }
  assert.ok(ranges.every(([, , length]) => length > 0 && length <= 64 * 1024));
});

test("clients that share memory read the index once per version", async (t) => {
  const rows = (n) => `select i::int as id, md5(i::varchar) as noise from range(${n}) r(i)`;
  const { build, connect } = await setup(t, rows(20000));
  await build({ byId: exact("id") });
  const reads = [];
  const { search, io } = await connect(reads);
  const memory = new Map();
  const indexReads = async (id) => {
    reads.length = 0;
    const db = await createClient(search, { ...io, memory });
    const found = await db.items.byId(id);
    return [found.length, reads.filter(([path]) => path.endsWith("index.zst")).length];
  };
  assert.deepEqual(await indexReads(1), [1, 1]);
  assert.deepEqual(await indexReads(19999), [1, 0]);
  const kept = [...memory.keys()];
  const other = new Map([["another-version:key", 1]]);
  const db = await createClient(search, { ...io, memory: other });
  await db.items.byId(1);
  assert.deepEqual([...other.keys()], kept);
  const failing = new Map();
  let fail = true;
  const files = (path) => (fail && path.endsWith("index.zst") ? Promise.reject(Error("down")) : io.files(path));
  const flaky = await createClient(search, { ...io, files, memory: failing });
  await assert.rejects(flaky.items.byId(1), /down/);
  assert.deepEqual([...failing.keys()].filter((key) => key.includes("index")), []);
  fail = false;
  assert.equal((await flaky.items.byId(1)).length, 1);
  // A server can answer with something else than the file.
  const page = async (_path, _offset, length) => new TextEncoder().encode("<html>".padEnd(length)).buffer;
  const wrong = await createClient(search, { ...io, range: page });
  await assert.rejects(wrong.items.byId(1), { code: "SDB_READ_FAILED", message: /data\.sst/ });
});

test("a large index is split into pages, and a search reads only the pages it needs", async (t) => {
  // Long keys make the index large. Every 100th key has rows in several pages.
  const { build, connect, outDir } = await setup(
    t,
    `select k || repeat(md5(k::varchar), 60) as id, k::bigint * 4611686018427 as big, n::int as n
     from (select i // 2 as k, i as n from range(4000) r(i)
       union all select k * 100, 10000 + k * 1000 + j from range(20) a(k), range(200) b(j))`,
  );
  await build({ byId: exact("id"), idParquet: parquetExact("id"), byBig: exact("big") });
  const paths = await readdir(outDir, { recursive: true });
  const root = JSON.parse(
    zstdDecompressSync(await readFile(join(outDir, paths.find((path) => path.endsWith(join("byId", "index.zst")))))),
  );
  assert.ok(root.keys.length > 20 && root.blocks.length === root.keys.length + 1);
  const { db } = await connect();
  const all = (await db.items.byBig.many(Array.from({ length: 2000 }, (_, i) => BigInt(i) * 4611686018427n)))
    .map(({ id, n }) => [id, n]);
  assert.equal(all.length, 8000);
  const expected = Map.groupBy(all, ([id]) => id);
  const numbers = (rows) => rows.map(({ n }) => n).sort((a, b) => a - b);
  const reads = [];
  const { search, io } = await connect(reads);
  const memory = new Map();
  for (const [id, rows] of expected) {
    const db = await createClient(search, { ...io, memory });
    assert.deepEqual(numbers(await db.items.byId(id)), rows.map(([, n]) => n).sort((a, b) => a - b));
  }
  const some = [...expected.keys()].filter((_, i) => i % 7 === 0);
  const wanted = [...some, "", "zzz", some[3] + "x"];
  assert.deepEqual(numbers(await db.items.byId.many(wanted)), numbers(await db.items.idParquet.many(wanted)));

  // The first search reads the index, a page and a block. Clients that share memory share pages.
  const one = [...expected].find(([, rows]) => rows.length === 2)[0];
  const shared = new Map();
  for (const count of [3, 1]) {
    const db = await createClient(search, { ...io, memory: shared });
    reads.length = 0;
    await db.items.byId(one);
    assert.equal(reads.filter(([path]) => path.includes("byId")).length, count);
  }

  // A page that failed is read again.
  let fail = true;
  const range = (path, ...rest) => (fail ? Promise.reject(Error("down")) : io.range(path, ...rest));
  const flaky = await createClient(search, { ...io, range });
  await assert.rejects(Promise.all([flaky.items.byId(one), flaky.items.byId(one)]), /down/);
  fail = false;
  assert.equal((await flaky.items.byId(one)).length, 2);
});

test("many scattered keys read blocks close to each other in one range", async (t) => {
  const { build, connect } = await setup(
    t,
    `select i::int as id, md5(i::varchar) || md5((i * 7)::varchar) || md5((i * 11)::varchar) as noise
     from range(20000) r(i)`,
  );
  await build({ byId: exact("id") });
  const reads = [];
  const { db } = await connect(reads);
  const keys = [4000, 4300, 4600, 4900, 15000];
  assert.deepEqual((await db.items.byId.many(keys)).map(({ id }) => id), keys);
  assert.equal(reads.filter(([path]) => path.endsWith("data.sst")).length, 2);
});

test("many keys read neighboring blocks in one range", async (t) => {
  const { build, connect } = await setup(
    t,
    `select i::int as id, md5(i::varchar) || md5((i * 7)::varchar) || md5((i * 11)::varchar) as noise
     from range(20000) r(i)`,
  );
  await build({ byId: exact("id") });
  const reads = [];
  const near = Array.from({ length: 5000 }, (_, i) => 8000 + i);
  const far = [...near, 0, 19999, 1, 0];
  for (const [keys, rows, ranges] of [[near, 5000, 1], [far, 5003, 3]]) {
    const { db } = await connect(reads);
    reads.length = 0;
    assert.equal((await db.items.byId.many(keys)).length, rows);
    assert.equal(reads.filter(([path]) => path.endsWith("data.sst")).length, ranges);
  }
});

test("a failed index read is tried again", async (t) => {
  const { build, connect } = await setup(t, "select 'a' as id");
  await build({ byId: exact("id") });
  const { search, io } = await connect();
  let fail = true;
  const files = (path) => (fail && path.endsWith("index.zst") ? null : io.files(path));
  const db = await createClient(search, { ...io, files });
  await assert.rejects(db.items.byId("a"), /Missing sstable index byId/);
  fail = false;
  assert.deepEqual(await db.items.byId("a"), [{ id: "a" }]);
});

test("rejects settings, hosts and clients that cannot work", async (t) => {
  const { build, connect } = await setup(t, "select 'a' as id, 1.5::double as rate");
  await assert.rejects(build({ byId: exact("code") }), /unknown column code. Found: id, rate/);
  await assert.rejects(build({ byRate: exact("rate") }), /indexes.items.byRate: rate is real/);
  await assert.rejects(build({ byId: exact("id") }, workersAssets()), /needs a host that serves parts/);
  await build({ byId: exact("id") });
  const { search, io } = await connect();
  await assert.rejects(createClient(search, { files: io.files }), /Pass range to createClient/);
});

test("a missing key stops the build", async (t) => {
  const { build } = await setup(t, "select * from (values ('a'), (null)) x(id)");
  await assert.rejects(build({ byId: exact("id") }), /null key in id/);
});

test("a table without rows returns nothing", async (t) => {
  const { build, connect } = await setup(t, "select 'a' as id where false");
  await build({ byId: exact("id") });
  const { db } = await connect();
  assert.deepEqual(await db.items.byId("a"), []);
});

test("a BLOB column comes back as the same bytes from both engines", async (t) => {
  // Every byte value, an empty value and NULL. A list of BLOBs too.
  const { build, connect, outDir } = await setup(
    t,
    `select i::int as id,
       case when i % 7 = 0 then null when i % 7 = 1 then ''::blob
         else unhex(repeat(printf('%02x', i % 256), 1 + i % 5) || 'ff00') end as body,
       [unhex(printf('%02x', i % 256)), null] as parts
     from range(600) r(i)`,
  );
  await build({ byId: exact("id"), idParquet: parquetExact("id") });
  const { db } = await connect();
  const generated = await readFile(join(outDir, "../sdb.generated.ts"), "utf8");
  assert.match(generated, /body: nullable\(bytes\(\)\)/);
  assert.match(generated, /parts: list\(nullable\(bytes\(\)\)\)/);
  for (let i = 0; i < 600; i += 13) {
    const byte = i % 256;
    const body =
      i % 7 === 0 ? null : i % 7 === 1 ? [] : [...Array(1 + (i % 5)).fill(byte), 0xff, 0x00];
    for (const rows of [await db.items.byId(i), await db.items.idParquet(i)]) {
      assert.equal(rows.length, 1);
      const [row] = rows;
      assert.ok(row.body === null || row.body instanceof Uint8Array);
      assert.deepEqual(row.body && [...row.body], body);
      assert.deepEqual([...row.parts[0]], [byte]);
      assert.equal(row.parts[1], null);
    }
  }
});

test("a large table is sorted in ranges of keys, and a small one at once", async () => {
  const { splitKeys } = await import("../dist/plugins/engine/sstable/build.js");
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    // 300 rows of about 1,000 bytes. Keys repeat, and one key holds more than a range.
    await db.run(`create table rows as select case when i < 40 then 'big' else 'k' || (i // 3) end as name,
      repeat('x', 1000) as body, unhex(repeat('00', 30)) as raw, [i] as codes, i as n from range(300) r(i)`);
    const logical = {
      name: { kind: "text", nullable: false },
      body: { kind: "text", nullable: false },
      raw: { kind: "bytes", nullable: false },
      codes: { kind: "list", element: { kind: "bigint", nullable: false }, nullable: false },
      n: { kind: "bigint", nullable: false },
    };
    assert.deepEqual(await splitKeys(db, "rows", logical, "name"), []);
    const large = { largeRow: 500, largeTable: 100_000, rangeBytes: 20_000 };
    const small = { largeRow: 5000, longTable: 100_000, longRangeBytes: 20_000 };
    for (const sizes of [large, small])
      for (const key of ["name", "n"]) {
        const starts = await splitKeys(db, "rows", logical, key, sizes);
        assert.ok(starts.length > 5);
        // Each start is after the one before.
        for (const [i, start] of starts.entries()) if (i) assert.ok(starts[i - 1] < start);
      }
    // The rows are large but the table is small, or the rows are small and the table is not large enough.
    assert.deepEqual(await splitKeys(db, "rows", logical, "name", { ...large, largeTable: 1e9 }), []);
    assert.deepEqual(await splitKeys(db, "rows", logical, "name", { ...small, longTable: 1e9 }), []);
  } finally {
    db.closeSync();
    instance.closeSync();
  }
});

test("sorting in ranges of keys writes the same files", async (t) => {
  const { sortSizes } = await import("../dist/plugins/engine/sstable/build.js");
  const before = { ...sortSizes };
  t.after(() => Object.assign(sortSizes, before));
  const files = async (sizes) => {
    Object.assign(sortSizes, before, sizes);
    const { build, outDir } = await setup(
      t,
      `select (i % 7000)::int as id, case when i % 3 = 0 then 'many' else '𠮷' || (i % 900) end as name,
         (9007199254740993 - i)::bigint as big, md5(i::varchar) as body
       from range(20000) r(i) order by hash(i)`,
    );
    await build({ byId: exact("id"), byName: exact("name"), byBig: exact("big") });
    const paths = (await readdir(outDir, { recursive: true })).filter((path) => /[.](sst|zst)$/.test(path)).sort();
    return Promise.all(paths.map(async (path) => (await readFile(join(outDir, path))).toString("base64")));
  };
  const whole = await files({});
  assert.equal(whole.length, 6);
  assert.deepEqual(await files({ longTable: 1000, longRangeBytes: 100_000 }), whole);
  assert.deepEqual(await files({ largeRow: 10, largeTable: 1000, rangeBytes: 100_000 }), whole);
});

test("a source that reorders its columns keeps the generated file, so deployed apps follow the new index", async (t) => {
  const { build, outDir } = await setup(t, "select i::int as id, 'n' || i as name, i % 3 as kind from range(50) r(i)");
  const generated = () => readFile(join(outDir, "../sdb.generated.ts"), "utf8");
  await build({ byId: exact("id"), idParquet: parquetExact("id") });
  const first = await generated();
  const file = join(outDir, "../rows.parquet");
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    await db.run(`copy (select 'm' || i as name, i % 3 as kind, i::int as id from range(60) r(i)) to '${file}' (format parquet)`);
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  await build({ byId: exact("id"), idParquet: parquetExact("id") });
  assert.equal(await generated(), first);
});

test("a STRUCT column comes back as the same object from both engines", async (t) => {
  const { build, connect, outDir } = await setup(
    t,
    `select i::int as id,
       case when i % 5 = 0 then null else {
         'name': 'n' || i, 'big': 9007199254740993 + i, 'day': date '2000-01-01' + i::int,
         'tags': [i::int, null], 'inner': {'a b': i % 2 = 0, 'raw': unhex(printf('%02x', i % 256))},
         'gone': case when i % 2 = 0 then null else i / 4 end } end as info,
       [{'k': 'x' || i, 'v': i::int}] as pairs
     from range(200) r(i)`,
  );
  const searches = { byId: exact("id"), idParquet: parquetExact("id") };
  await build(searches);
  const generated = await readFile(join(outDir, "../sdb.generated.ts"), "utf8");
  assert.match(generated, /info: nullable\(struct\(\{ "name": nullable\(text\(\)\), "big": /);
  assert.match(generated, /"inner": nullable\(struct\(\{ "a b": nullable\(boolean\(\)\), "raw": nullable\(bytes\(\)\) \}\)\)/);
  // The second build reads the types back from the generated file.
  await build(searches);
  assert.equal(await readFile(join(outDir, "../sdb.generated.ts"), "utf8"), generated);
  const { db } = await connect();
  for (const i of [0, 1, 2, 7, 199]) {
    const expected = {
      id: i,
      info:
        i % 5 === 0
          ? null
          : {
              name: "n" + i,
              big: 9007199254740993n + BigInt(i),
              day: new Date(Date.UTC(2000, 0, 1 + i)),
              tags: [i, null],
              inner: { "a b": i % 2 === 0, raw: new Uint8Array([i % 256]) },
              gone: i % 2 === 0 ? null : i / 4,
            },
      pairs: [{ k: "x" + i, v: i }],
    };
    for (const rows of [await db.items.byId(i), await db.items.idParquet(i)]) assert.deepEqual(rows, [expected]);
  }
});

test("the Parquet engine writes the same files when it sorts a table of large rows in parts", async (t) => {
  const { sortSizes } = await import("../dist/plugins/engine/parquet/planner/write.js");
  const { build, outDir } = await setup(
    t,
    `select (i % 700)::int as id, 'n' || (i % 90) as name, repeat(md5(i::varchar), 20) as body
     from range(4000) r(i) order by hash(i)`,
  );
  const files = async () => {
    const found = {};
    for (const name of (await readdir(outDir, { recursive: true })).sort()) {
      const body = await readFile(join(outDir, name)).catch(() => null);
      if (body && !name.endsWith("manifest.json")) found[name] = body.toString("base64");
    }
    return found;
  };
  const searches = { idParquet: parquetExact("id"), nameParquet: parquetExact("name") };
  await build(searches);
  const whole = await files();
  assert.ok(Object.keys(whole).length > 3);
  const before = { ...sortSizes };
  t.after(() => Object.assign(sortSizes, before));
  Object.assign(sortSizes, { largeRow: 100, largeTable: 1000, sortBytes: 50_000 });
  await rm(outDir, { recursive: true });
  await build(searches);
  assert.deepEqual(await files(), whole);
});

test("chooses Zstandard compression per search without changing returned rows", async (t) => {
  for (const zstdLevel of [null, 0, -1, 1.5, 20, "3"])
    assert.throws(() => exact("id", { zstdLevel }), /zstdLevel/);
  assert.match(exact("id", { zstdLevel: 9 }).code.text, /zstdLevel.*9/);
  const { build, connect } = await setup(
    t,
    "select i::int as id, repeat('tag' || (i % 123), 6) as label from range(10000) t(i)",
  );
  await build({ fast: exact("id", { zstdLevel: 1 }), dense: exact("id", { zstdLevel: 19 }) });
  const reads = [];
  const { db } = await connect(reads);
  const keys = [0, 5000, 9999];
  const first = await db.items.fast.many(keys);
  const bytes = () => reads.filter(([path]) => path.endsWith("data.sst")).reduce((n, r) => n + r[2], 0);
  const fast = bytes();
  reads.length = 0;
  assert.equal(first.length, keys.length);
  assert.deepEqual(await db.items.dense.many(keys), first);
  assert.ok(fast > 0 && bytes() > 0);
  assert.notEqual(bytes(), fast);
});

test("numeric keys named k or v retain numeric block order", async (t) => {
  const { build, connect } = await setup(
    t,
    "select i::int as k, (20000-i)::int as v, md5(i::varchar) as payload from range(20000) t(i)",
  );
  await build({ byK: exact("k"), byV: exact("v") });
  const { db } = await connect();
  for (const key of [2, 10, 100, 9000, 11000, 19000]) {
    assert.deepEqual((await db.items.byK(key)).map(row => row.k), [key]);
    assert.deepEqual((await db.items.byV(key)).map(row => row.v), [key]);
  }
});

test("compresses at the chosen level when a block is split to fit maxReadBytes", async (t) => {
  const { build, outDir } = await setup(
    t,
    "select i::int as id, md5(i::varchar) || md5((i % 500)::varchar) as code from range(8000) t(i)",
  );
  const maxReadBytes = 4 * 1024;
  await build({ normal: exact("id"), dense: exact("id", { zstdLevel: 19 }) }, undefined, { maxReadBytes });
  const paths = await readdir(outDir, { recursive: true });
  const read = async (name) => {
    const path = join(outDir, paths.find((path) => path.endsWith(join(name, "index.zst"))));
    return JSON.parse(zstdDecompressSync(await readFile(path))).lengths;
  };
  const [normal, dense] = [await read("normal"), await read("dense")];
  const sum = (lengths) => lengths.reduce((a, b) => a + b, 0);
  // Rows take more than 500 KB as JSON, so blocks of 16 KB would be about 40.
  assert.ok(dense.length > 60 && dense.every((length) => length <= maxReadBytes));
  assert.ok(sum(dense) < sum(normal));
});

test("searches of one client share the blocks they read", async (t) => {
  const { build, connect } = await setup(
    t,
    `select 'k' || lpad(i::varchar, 5, '0') as id, [i::int, i::int + 1] as list, md5(i::varchar) || md5((i * 7)::varchar) as noise
     from range(60000) r(i)`,
  );
  await build({ byId: exact("id") });
  const reads = [];
  const { db, search, io } = await connect(reads);
  const { byId } = db.items;
  await byId("k00000");
  reads.length = 0;
  const [[a], [b], [c]] = await Promise.all([byId("k30000"), byId("k30000"), byId.many(["k30000"])]);
  const [d] = await byId("k30000");
  assert.equal(reads.length, 1);
  // Callers may change the rows they get.
  a.list.push(0);
  a.id = "changed";
  for (const row of [b, c, d]) assert.deepEqual([row.id, row.list], ["k30000", [30000, 30001]]);

  // Another client reads for itself, because clients of other requests must not wait for each other.
  const other = await createClient(search, io);
  await other.items.byId("k30000");
  assert.equal(reads.filter(([path]) => path.endsWith("data.sst")).length, 2);

  // Old blocks are dropped, so the memory stays limited.
  const keys = Array.from({ length: 300 }, (_, i) => "k" + String(i * 200).padStart(5, "0"));
  for (const key of keys) assert.equal((await byId(key))[0].id, key);
  reads.length = 0;
  await byId(keys[1]);
  assert.equal(reads.length, 1);
  await byId(keys.at(-1));
  assert.equal(reads.length, 1);
  // One search over the limit returns every row.
  const all = Array.from({ length: 60000 }, (_, i) => "k" + String(i).padStart(5, "0"));
  assert.deepEqual((await byId.many(all)).map((row) => row.id), all);
});

test("a failed read is not kept", async (t) => {
  const { build, connect } = await setup(t, "select i::int as id from range(100) r(i)");
  await build({ byId: exact("id") });
  const { search, io } = await connect();
  let fail = true;
  const db = await createClient(search, {
    ...io,
    range: (...args) => (fail ? Promise.reject(new Error("offline")) : io.range(...args)),
  });
  const failed = await Promise.allSettled([db.items.byId(1), db.items.byId(2)]);
  assert.deepEqual(failed.map(({ status }) => status), ["rejected", "rejected"]);
  fail = false;
  assert.deepEqual(await db.items.byId(1), [{ id: 1 }]);
});

test("finds all rows of a single key per block and preserves order for shared blocks", async (t) => {
  const { build, connect } = await setup(t, `
    select i::int as id, case
      when i < 2 then ''
      when i < 6000 then 'a'
      when i < 6002 then chr(57344)
      else chr(65536) end as label,
      (i - 3000)::bigint * 1000000000000 as big
    from range(6010) r(i) order by hash(i)`);
  await build({ text: exact("label"), number: exact("id"), big: exact("big") });
  const { db: { items } } = await connect();
  assert.equal((await items.text("a")).length, 5998);
  assert.equal((await items.text("")).length, 2);
  assert.deepEqual(await items.text("b"), []);
  assert.equal((await items.text("\u{10000}")).length, 8);
  assert.equal((await items.text("\ue000")).length, 2);
  assert.deepEqual((await items.number.many([6009, 0, 1, 1, 9999])).map(r => r.id), [0, 1, 6009]);
  assert.deepEqual((await items.big.many([0n, -3000000000000000n])).map(r => r.id), [0, 3000]);
});
