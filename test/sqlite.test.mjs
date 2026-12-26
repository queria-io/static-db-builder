import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { sqlite } from "static-db-builder/engine/sqlite";
import { useWasm } from "static-db-builder/engine/sqlite/client";
import { objectStorage } from "static-db-builder/host/object-storage";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { parquet } from "static-db-builder/source/parquet";
import { encodePointer } from "../dist/core/transport.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const wasm = await readFile(join(root, "node_modules/@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"));
useWasm(wasm);

async function setup(t, select) {
  const dir = await mkdtemp(join(tmpdir(), "sdb-sqlite-"));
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
  const build = (items, host = objectStorage()) =>
    buildProject({
      source: parquet({ items: file }),
      host: { ...host, directory: join(outDir, "data") },
      output,
      indexes: { items },
      check: false,
    });
  async function connect(reads = [], memory = undefined, change = (data) => data) {
    const { search } = await import(pathToFileURL(output).href + "?" + Math.random());
    const local = (path) => join(outDir, path.replace(/^builds\/[^/]+\//, ""));
    return createClient(search, {
      memory,
      async files(path) {
        if (path.startsWith("current/")) {
          const manifest = JSON.parse(await readFile(join(outDir, "data/manifest.json"), "utf8"));
          return encodePointer({ ...manifest, preload: {} }).buffer;
        }
        const body = await readFile(local(path)).catch(() => null);
        return body && new Uint8Array(body).buffer;
      },
      async range(path, offset, length) {
        reads.push(length);
        const handle = await open(local(path));
        try {
          const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, offset);
          return change(new Uint8Array(buffer.subarray(0, bytesRead)).buffer, offset);
        } finally {
          await handle.close();
        }
      },
    });
  }
  return { build, connect };
}

const items = `select i::integer as id, 'item ' || i as label, (i % 7)::integer as kind, (i * 1.5)::double as price,
  i % 2 = 0 as even, repeat(md5(i::varchar), 8) as body from range(50000) t(i)`;

test("WebAssembly that does not load is an error of the setup, and the next query tries again", async (t) => {
  const { build, connect } = await setup(t, "select 1::integer as id");
  await build({ sql: sqlite() });
  const db = await connect();
  const query = () => db.items.sql("select id from items");
  try {
    for (const wrong of [undefined, new Uint8Array(8), new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])]) {
      useWasm(wrong);
      await assert.rejects(query(), { code: "SDB_READ_FAILED", message: /useWasm\(\)/ });
    }
  } finally {
    useWasm(wasm);
  }
  assert.deepEqual(await query(), [{ id: 1 }]);
});

test("a file that is not from sdb build is a failed read, and the next query reads it again", async (t) => {
  const { build, connect } = await setup(t, items);
  await build({ sql: sqlite({ indexes: [["id"]] }) });
  // A page instead of the whole file, or only instead of its later parts.
  for (const from of [0, 1]) {
    let down = true;
    const change = (data, offset) =>
      down && offset >= from ? new TextEncoder().encode("<!doctype html>".padEnd(data.byteLength)).buffer : data;
    const db = await connect([], new Map(), change);
    const query = () => db.items.sql("select id from items where id = ?", [40000]);
    for (let i = 0; i < 2; i++)
      await assert.rejects(query(), { code: "SDB_READ_FAILED", message: /data\.sqlite/ });
    down = false;
    assert.deepEqual(await query(), [{ id: 40000 }]);
    await assert.rejects(db.items.sql("selec 1"), { code: "SDB_INVALID_ARGUMENT" });
  }
});

test("sql returns the rows of a query with parameters", async (t) => {
  const { build, connect } = await setup(t, items);
  await build({ sql: sqlite({ indexes: [["id"], ["kind", "price"]] }) });
  const db = await connect();
  assert.deepEqual(await db.items.sql("select id, label, kind, price, even from items where id = ?", [12345]), [
    { id: 12345, label: "item 12345", kind: 4, price: 18517.5, even: 0 },
  ]);
  assert.deepEqual(
    await db.items.sql("select kind, count(*) as n from items where kind in (?, ?) group by kind order by kind", [1, 2]),
    [
      { kind: 1, n: 7143 },
      { kind: 2, n: 7143 },
    ],
  );
  assert.deepEqual(
    (await db.items.sql("select id from items where kind = ? and price < ? order by price desc limit 2", [3, 100])).map((r) => r.id),
    [66, 59],
  );
  assert.deepEqual(await db.items.sql("select id from items where id = ?", [-1]), []);
});

test("a query on indexed columns reads a small part of the file", async (t) => {
  const { build, connect } = await setup(t, items);
  await build({ sql: sqlite({ indexes: [["id"]] }) });
  const reads = [];
  const db = await connect(reads);
  await db.items.sql("select label from items where id = ?", [7]);
  const first = reads.reduce((a, b) => a + b, 0);
  assert.ok(first < 256 * 1024, String(first));
  reads.length = 0;
  await db.items.sql("select label from items where id = ?", [40000]);
  assert.ok(reads.reduce((a, b) => a + b, 0) < 128 * 1024);
  // No index holds body, so the query reads the table, and the limit stops it.
  await assert.rejects(
    db.items.sql("select count(*) from items where body like ?", ["%zz%"], { maxReadBytes: 256 * 1024 }),
    /read more than 262144 bytes of items\. Add an index/,
  );
  // The client still answers after a stopped query.
  assert.deepEqual(await db.items.sql("select id from items where id = ?", [3]), [{ id: 3 }]);
});

test("a scan in order fetches several parts of the file in one read", async (t) => {
  const { build, connect } = await setup(t, items);
  await build({ sql: sqlite({ indexes: [["id"]] }) });
  const reads = [];
  const db = await connect(reads);
  assert.deepEqual(await db.items.sql("select count(*) as n from items where id >= 0"), [{ n: 50000 }]);
  assert.ok(Math.max(...reads) > 16 * 1024, String(Math.max(...reads)));
});

test("a query whose rows are far apart reads one part of the file at a time", async (t) => {
  const { build, connect } = await setup(
    t,
    `select i::integer as id, case when hash(i) % 301 = 1 then 'rare' else 'tag ' || (i % 500) end as tag,
      (i % 7)::integer as kind, repeat(md5(i::varchar), 8) as body from range(160000) t(i)`,
  );
  await build({ sql: sqlite({ indexes: [["kind", "id"], ["tag"]] }) });
  const reads = [];
  const db = await connect(reads);
  const rows = await db.items.sql("select count(body) as n from items where tag = ?", ["rare"], {
    maxReadBytes: 64 * 1024 * 1024,
  });
  assert.ok(rows[0].n > 400, String(rows[0].n));
  // Reading ahead after two neighbors that happen to be next to each other would add a fifth or more.
  const bytes = reads.reduce((a, b) => a + b, 0);
  assert.ok(bytes < reads.length * 16 * 1024 * 1.05, `${bytes} ${reads.length}`);
});

test("rows are stored in the order of the first index", async (t) => {
  const bytesOf = async (indexes) => {
    const { build, connect } = await setup(t, items);
    await build({ sql: sqlite({ indexes }) });
    const reads = [];
    const db = await connect(reads);
    const [{ n }] = await db.items.sql("select count(body) as n from items where kind = ? and id < ?", [3, 20000], {
      maxReadBytes: 64 * 1024 * 1024,
    });
    assert.equal(n, 2857);
    return reads.reduce((a, b) => a + b, 0);
  };
  const together = await bytesOf([["kind", "id"], ["id"]]);
  const apart = await bytesOf([["id"], ["kind", "id"]]);
  assert.ok(together * 2 < apart, `${together} ${apart}`);
});

test("clients that share memory read a part of the file once", async (t) => {
  const { build, connect } = await setup(t, items);
  await build({ sql: sqlite({ indexes: [["id"]] }) });
  const memory = new Map();
  const first = [];
  const second = [];
  const query = (db) => db.items.sql("select label from items where id = ?", [123]);
  assert.deepEqual(await query(await connect(first, memory)), [{ label: "item 123" }]);
  assert.deepEqual(await query(await connect(second, memory)), [{ label: "item 123" }]);
  assert.ok(first.length > 0);
  assert.equal(second.length, 0);
});

test("queries that run at the same time each get their own rows", async (t) => {
  const { build, connect } = await setup(t, items);
  await build({ sql: sqlite({ indexes: [["id"]] }) });
  const db = await connect();
  const rows = await Promise.all([1, 2, 3, 4].map((id) => db.items.sql("select id from items where id = ?", [id])));
  assert.deepEqual(rows.flat().map((r) => r.id), [1, 2, 3, 4]);
});

test("queries of two clients run one after another", async (t) => {
  const { build, connect } = await setup(t, items);
  await build({ sql: sqlite({ indexes: [["id"]] }) });
  const [a, b] = await Promise.all([connect(), connect()]);
  const count = (search) => search("select count(*) as n from items").then(([row]) => row.n);
  const counts = await Promise.all([a.items.sql, b.items.sql, a.items.sql, b.items.sql].map(count));
  assert.equal(new Set(counts).size, 1);
});

test("a query works again after a read that failed", async (t) => {
  const { build, connect } = await setup(t, items);
  await build({ sql: sqlite({ indexes: [["id"]] }) });
  // The harness records each range read with push, so a push that throws is a read that fails.
  const flaky = { length: 0, fail: false, push() { if (this.fail) { this.fail = false; throw Error("offline"); } } };
  const db = await connect(flaky);
  flaky.fail = true;
  await assert.rejects(db.items.sql("select count(*) as n from items"), /offline/);
  const [{ n }] = await db.items.sql("select count(*) as n from items");
  assert.ok(n > 0);
  // The same for a read in the middle of a query, after the file is open.
  const later = await connect(flaky);
  await later.items.sql("select 1");
  flaky.fail = true;
  await assert.rejects(later.items.sql("select count(*) as n from items"), /offline/);
  assert.deepEqual(await later.items.sql("select count(*) as n from items"), [{ n }]);
});

test("the same rows give the same file whatever their order in the source", async (t) => {
  const bytes = async (order) => {
    const { build, connect } = await setup(t, `select * from (${items}) where id < 500 order by ${order}`);
    await build({ sql: sqlite({ indexes: [["kind"]] }) });
    return (await (await connect()).items.sql("select group_concat(id) as ids from (select id from items limit 20)"))[0].ids;
  };
  assert.equal(await bytes("id"), await bytes("id desc"));
});

test("the build and the client name what they cannot do", async (t) => {
  const { build, connect } = await setup(t, items);
  await assert.rejects(build({ sql: sqlite({ indexes: [["missing"]] }) }), /unknown column missing/);
  await assert.rejects(build({ sql: sqlite() }, workersAssets()), /serves parts of a file/);
  const lists = await setup(t, `select 1 as id, [1, 2] as tags`);
  await assert.rejects(lists.build({ sql: sqlite() }), /items\.tags is list, which the sqlite engine cannot store/);
  await build({ sql: sqlite() });
  const db = await connect();
  await assert.rejects(db.items.sql("select nope from items"), /sqlite: .*nope/);
  await assert.rejects(db.items.sql("delete from items"), /sqlite: /);
  const one = "select id from items where id = ?";
  for (const args of [[one], [one, 1], [one, [undefined]], [one, [new Date()]], [one, null], [one, [1], { maxReadBytes: "x" }], [one, [1], { limit: 1 }], [1], ["selec"]])
    await assert.rejects(db.items.sql(...args), { code: "SDB_INVALID_ARGUMENT" }, JSON.stringify(args));
});
