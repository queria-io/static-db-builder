import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { DuckDBInstance } from "@duckdb/node-api";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { grid } from "static-db-builder/engine/zarr";
import { objectStorage } from "static-db-builder/host/object-storage";
import { parquet } from "static-db-builder/source/parquet";
import { encodePointer } from "../dist/core/transport.js";

const root = fileURLToPath(new URL("..", import.meta.url));

async function setup(t, select) {
  const dir = await mkdtemp(join(tmpdir(), "sdb-zarr-"));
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
  const build = (cells, host = objectStorage()) =>
    buildProject({
      source: parquet({ cells: file }),
      host: { ...host, directory: join(outDir, "data") },
      output,
      indexes: { cells },
      check: false,
    });
  async function connect(reads = []) {
    const { search } = await import(pathToFileURL(output).href + "?" + Math.random());
    const local = (path) => join(outDir, path.replace(/^builds\/[^/]+\//, ""));
    return createClient(search, {
      async files(path) {
        if (path.startsWith("current/")) {
          const manifest = JSON.parse(await readFile(join(outDir, "data/manifest.json"), "utf8"));
          return encodePointer({ ...manifest, preload: {} }).buffer;
        }
        if (path.includes("/zarr/")) reads.push(path.split("/zarr/")[1]);
        const body = await readFile(local(path)).catch(() => null);
        return body && new Uint8Array(body).buffer;
      },
    });
  }
  return { build, connect, store: join(outDir, "data/zarr/cells") };
}

// A grid of 10 by 12 where the cells of one corner have no rows.
const cells = `select y::integer as y, x::integer as x, (y * 100 + x)::float as height
  from range(10) a(y), range(12) b(x) where not (y >= 8 and x >= 8)`;

test("grid reads a range of cells, with NaN where the table has no row", async (t) => {
  const { build, connect } = await setup(t, cells);
  await build({ height: grid("height", { axes: ["y", "x"], chunks: [4, 4] }) });
  const db = await connect();
  assert.deepEqual(await db.cells.height([2, 4], [3, 6]), {
    shape: [2, 3],
    data: new Float32Array([203, 204, 205, 303, 304, 305]),
  });
  // Across chunks, into the corner without rows, and past the end of both axes.
  const { shape, data } = await db.cells.height([7, 11], [7, 13]);
  assert.deepEqual(shape, [4, 6]);
  assert.deepEqual(
    [...data].map((v) => (Number.isNaN(v) ? null : v)),
    [707, 708, 709, 710, 711, null, 807, null, null, null, null, null, 907, null, null, null, null, null, null, null, null, null, null, null],
  );
  assert.deepEqual(await db.cells.height([3, 3], [0, 5]), { shape: [0, 5], data: new Float32Array(0) });
});

test("a read fetches only the chunks its ranges touch", async (t) => {
  const { build, connect } = await setup(t, cells);
  await build({ height: grid("height", { axes: ["y", "x"], chunks: [4, 4] }) });
  const reads = [];
  const db = await connect(reads);
  await db.cells.height([0, 2], [0, 2]);
  assert.deepEqual(reads, ["cells/height/c/0/0"]);
  reads.length = 0;
  await db.cells.height([3, 5], [3, 9]);
  assert.deepEqual(reads.sort(), ["0/0", "0/1", "0/2", "1/0", "1/1", "1/2"].map((c) => "cells/height/c/" + c));
});

test("a lost chunk is an error, and a chunk without rows is not read", async (t) => {
  const { build, connect, store } = await setup(t, cells);
  await build({ height: grid("height", { axes: ["y", "x"], chunks: [4, 4] }) });
  const reads = [];
  const db = await connect(reads);
  assert.ok((await db.cells.height([8, 10], [8, 12])).data.every(Number.isNaN));
  assert.deepEqual(reads, []);
  await rm(join(store, "height/c/1/2"));
  await assert.rejects(db.cells.height([4, 8], [8, 12]), /Missing zarr chunk height\/c\/1\/2/);
});

test("the files are a Zarr v3 array of little-endian float32 chunks", async (t) => {
  const { build, store } = await setup(t, cells);
  await build({ height: grid("height", { axes: ["y", "x"], chunks: [4, 4] }) });
  const meta = JSON.parse(await readFile(join(store, "height/zarr.json"), "utf8"));
  assert.deepEqual(
    { ...meta, codecs: meta.codecs.map(({ name }) => name) },
    {
      zarr_format: 3,
      node_type: "array",
      shape: [10, 12],
      data_type: "float32",
      chunk_grid: { name: "regular", configuration: { chunk_shape: [4, 4] } },
      chunk_key_encoding: { name: "default", configuration: { separator: "/" } },
      fill_value: "NaN",
      codecs: ["bytes", "zstd"],
      dimension_names: ["y", "x"],
      attributes: {},
    },
  );
  const chunk = zstdDecompressSync(await readFile(join(store, "height/c/1/2")));
  const values = new Float32Array(chunk.buffer, chunk.byteOffset, 16);
  assert.deepEqual([...values.subarray(0, 5)], [408, 409, 410, 411, 508]);
  // The chunk of the corner without rows has no file.
  assert.deepEqual((await readdir(join(store, "height/c/2"))).sort(), ["0", "1"]);
});

test("one axis and three axes work the same way", async (t) => {
  const line = await setup(t, `select i::integer as i, (i * 2)::float as v from range(10) t(i)`);
  await line.build({ v: grid("v", { axes: ["i"], chunks: [4] }) });
  assert.deepEqual([...(await (await line.connect()).cells.v([3, 6])).data], [6, 8, 10]);
  const cube = await setup(
    t,
    `select t::integer as t, y::integer as y, x::integer as x, (t * 100 + y * 10 + x)::integer as v
     from range(3) a(t), range(3) b(y), range(3) c(x)`,
  );
  await cube.build({ v: grid("v", { axes: ["t", "y", "x"], chunks: [2, 2, 2] }) });
  assert.deepEqual([...(await (await cube.connect()).cells.v([1, 3], [2, 3], [0, 2])).data], [120, 121, 220, 221]);
});

test("a read of more cells than maxCells is rejected before it reads", async (t) => {
  const { build, connect } = await setup(t, cells);
  await assert.rejects(build({ h: grid("height", { axes: ["y", "x"], maxCells: 0 }) }), /maxCells needs a positive whole number/);
  await build({ h: grid("height", { axes: ["y", "x"] }), few: grid("height", { axes: ["y", "x"], maxCells: 4 }) });
  const reads = [];
  const db = await connect(reads);
  const before = reads.length;
  await assert.rejects(db.cells.h([0, 1e6], [0, 1e6]), { code: "SDB_INVALID_ARGUMENT" });
  await assert.rejects(db.cells.few([0, 2], [0, 3]), /6 cells, more than 4/);
  assert.deepEqual((await db.cells.few([0, 1e6], [1, 1])).shape, [1e6, 0]);
  assert.equal(reads.length, before);
  assert.equal((await db.cells.few([0, 2], [0, 2])).data.length, 4);
});

test("the build and the client name what they cannot do", async (t) => {
  const { build, connect } = await setup(t, cells);
  await assert.rejects(build({ h: grid("height", { axes: ["y", "z"] }) }), /unknown column z/);
  await assert.rejects(build({ h: grid("height", { axes: ["y", "x"], chunks: [4] }) }), /chunks needs one positive whole number for each axis/);
  await assert.rejects(build({ h: grid("height", { axes: ["height"] }) }), /height is real, expected integer/);
  const twice = await setup(t, `select 1 as y, 1 as x, 1.0::float as height union all select 1, 1, 2.0::float`);
  await assert.rejects(twice.build({ h: grid("height", { axes: ["y", "x"] }) }), /1 rows share a position/);
  const below = await setup(t, `select -1 as y, 1 as x, 1.0::float as height`);
  await assert.rejects(below.build({ h: grid("height", { axes: ["y", "x"] }) }), /must be 0 or more/);
  await build({ h: grid("height", { axes: ["y", "x"] }) });
  const db = await connect();
  await assert.rejects(db.cells.h([0, 1]), /Pass 2 ranges, for y and x/);
  await assert.rejects(db.cells.h([0, 1], [2, 1]), /x expects a range/);
  await assert.rejects(db.cells.h([0, 1], undefined), /x expects a range/);
});
