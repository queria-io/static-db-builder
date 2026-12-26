import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { nearest } from "static-db-builder/engine/vector";
import { objectStorage } from "static-db-builder/host/object-storage";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { parquet } from "static-db-builder/source/parquet";
import { encodePointer } from "../dist/core/transport.js";

const root = fileURLToPath(new URL("..", import.meta.url));

async function setup(t, select) {
  const dir = await mkdtemp(join(tmpdir(), "sdb-vector-"));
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
  async function connect(reads = [], change = (_path, data) => data) {
    const { search } = await import(pathToFileURL(output).href + "?" + reads.length + Math.random());
    const local = (path) => join(outDir, path.replace(/^builds\/[^/]+\//, ""));
    return createClient(search, {
      async files(path) {
        reads.push([path]);
        if (path.startsWith("current/")) {
          const manifest = JSON.parse(await readFile(join(outDir, "data/manifest.json"), "utf8"));
          return encodePointer({ ...manifest, preload: {} }).buffer;
        }
        const body = await readFile(local(path)).catch(() => null);
        return body && change(path, new Uint8Array(body).buffer);
      },
      async range(path, offset, length) {
        reads.push([path, length]);
        const handle = await open(local(path));
        try {
          const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, offset);
          return new Uint8Array(buffer.subarray(0, bytesRead)).buffer;
        } finally {
          await handle.close();
        }
      },
    });
  }
  return { build, connect };
}

const points = `select i::integer as id, 'item ' || i as label, [cos(i * pi() / 8), sin(i * pi() / 8)]::float[] as embedding
  from range(16) t(i)`;

test("nearest returns the rows in order of cosine distance", async (t) => {
  const { build, connect } = await setup(t, points);
  await build({ similar: nearest("embedding") });
  const db = await connect();
  const hits = await db.items.similar([1, 0.01], { limit: 3 });
  assert.deepEqual(hits.map(({ row }) => row.id), [0, 1, 15]);
  assert.deepEqual(hits[0].row, { id: 0, label: "item 0", embedding: [1, 0] });
  assert.ok(hits[0].distance < hits[1].distance && hits[1].distance < hits[2].distance);
  assert.ok(Math.abs(hits[0].distance - (1 - Math.cos(0.01))) < 1e-6);
  // Length does not change the cosine distance.
  assert.deepEqual((await db.items.similar([50, 0.5], { limit: 3 })).map(({ row }) => row.id), [0, 1, 15]);
  assert.equal((await db.items.similar([0, 1])).length, 10);
});

test("nearest measures straight-line distance with metric euclidean", async (t) => {
  const { build, connect } = await setup(
    t,
    `select i::integer as id, [i::float, 0::float] as embedding from range(1, 6) t(i)`,
  );
  await build({ near: nearest("embedding", { metric: "euclidean" }) });
  const db = await connect();
  const hits = await db.items.near([3.4, 0], { limit: 2 });
  assert.deepEqual(hits.map(({ row }) => row.id), [3, 4]);
  assert.ok(Math.abs(hits[0].distance - 0.4) < 1e-6);
  // Cosine distance would put every row at the same distance here.
  assert.deepEqual((await db.items.near([100, 0], { limit: 1 }))[0].row.id, 5);
});

test("rows at the same distance come back in the same order on every build", async (t) => {
  const select = (order) =>
    `select id, [1::float, 0::float] as embedding from (select i::integer as id from range(40) t(i) order by ${order})`;
  const ids = async (order) => {
    const { build, connect } = await setup(t, select(order));
    await build({ similar: nearest("embedding") });
    return (await (await connect()).items.similar([1, 0], { limit: 5 })).map(({ row }) => row.id);
  };
  assert.deepEqual(await ids("id"), await ids("id desc"));
});

test("a search reads the vectors once and then only the blocks of the rows it returns", async (t) => {
  const { build, connect } = await setup(
    t,
    `select i::integer as id, repeat(md5(i::varchar), 20) as body, [cos(i), sin(i), cos(i * 2)]::float[] as embedding
     from range(5000) t(i)`,
  );
  await build({ similar: nearest("embedding") });
  const reads = [];
  const db = await connect(reads);
  const [first] = await db.items.similar([Math.cos(7), Math.sin(7), Math.cos(14)], { limit: 1 });
  assert.equal(first.row.id, 7);
  assert.ok(first.distance < 1e-6);
  const whole = reads.filter(([path, length]) => length === undefined && /vector\/items\/similar\//.test(path));
  assert.deepEqual(whole.map(([path]) => path.split("/").at(-1)).sort(), ["index.zst", "vectors.bin"]);
  const before = reads.length;
  await db.items.similar([Math.cos(9), Math.sin(9), Math.cos(18)], { limit: 1 });
  const later = reads.slice(before);
  assert.equal(later.length, 1);
  assert.match(later[0][0], /rows\.bin$/);
  assert.ok(later[0][1] < 16 * 1024);
});

test("the build names the vectors it cannot index", async (t) => {
  const fails = async (select, setting, message) => {
    const { build } = await setup(t, select);
    await assert.rejects(build(setting), message);
  };
  await fails(
    `select 1 as id, [1::float] as embedding union all select 2, [1::float, 2::float]`,
    { similar: nearest("embedding") },
    /vectors of 1 to 2 numbers/,
  );
  await fails(
    `select 1 as id, [0::float, 0::float] as embedding`,
    { similar: nearest("embedding") },
    /zero vector/,
  );
  await fails(
    `select 1 as id, null::float[] as embedding`,
    { similar: nearest("embedding") },
    /null vector/,
  );
  await fails(`select 1 as id, 'a' as embedding`, { similar: nearest("embedding") }, /expected a list of real/);
  const { build } = await setup(t, points);
  await assert.rejects(build({ similar: nearest("embedding") }, workersAssets()), /serves parts of a file/);
});

test("numbers that 32 bits cannot hold are rejected", async (t) => {
  const tiny = await setup(t, `select 1 as id, [1e-46, 0]::double[] as embedding`);
  await assert.rejects(tiny.build({ similar: nearest("embedding") }), /zero vector/);
  const huge = await setup(t, `select 1 as id, [1e39, 0]::double[] as embedding`);
  await assert.rejects(huge.build({ similar: nearest("embedding") }), /too large for 32 bits/);
  const { build, connect } = await setup(t, points);
  await build({ cos: nearest("embedding"), euc: nearest("embedding", { metric: "euclidean" }) });
  const db = await connect();
  await assert.rejects(db.items.cos([1e39, 0]), /fit in 32 bits/);
  await assert.rejects(db.items.euc([1e39, 0]), /fit in 32 bits/);
  await assert.rejects(db.items.cos([1e-46, 0]), /other than zero/);
});

test("a page instead of a file is a failed read", async (t) => {
  const { build, connect } = await setup(t, points);
  await build({ near: nearest("embedding") });
  for (const name of ["vectors.bin", "index.zst"])
    for (const length of [4096, 4097]) {
      const page = new TextEncoder().encode("<!doctype html>".padEnd(length)).buffer;
      const db = await connect([], (path, data) => (path.endsWith(name) ? page : data));
      await assert.rejects(db.items.near([1, 0]), { code: "SDB_READ_FAILED" }, `${name} ${length}`);
    }
});

test("a search rejects a vector of another length", async (t) => {
  const { build, connect } = await setup(t, points);
  await build({ similar: nearest("embedding") });
  const db = await connect();
  await assert.rejects(db.items.similar([1, 0, 0]), /expects 2 finite numbers/);
  await assert.rejects(db.items.similar([0, 0]), /other than zero/);
  await assert.rejects(db.items.similar([1, 0], { limit: 0 }), /positive integer/);
  await assert.rejects(db.items.similar([1, 0], { top: 1 }), /unknown search option top. Use one of: limit/);
  await assert.rejects(db.items.similar("10"), /list of numbers/);
  assert.deepEqual(await db.items.similar(Float32Array.of(1, 0)), await db.items.similar([1, 0]));
});
