import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { exact } from "static-db-builder/engine/sstable";
import { objectStorage } from "static-db-builder/host/object-storage";
import { parquet } from "static-db-builder/source/parquet";
import { encodePointer } from "../dist/core/transport.js";

const root = fileURLToPath(new URL("..", import.meta.url));

async function setup(t, select) {
  const dir = await mkdtemp(join(tmpdir(), "sdb-graph-"));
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
  const build = (links, host = objectStorage()) =>
    buildProject({
      source: parquet({ links: file }),
      host: { ...host, directory: join(outDir, "data") },
      output,
      indexes: { links },
      check: false,
    });
  async function connect(reads = []) {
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
        return body && new Uint8Array(body).buffer;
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

// A graph is a table of links with an exact() search on the column of the node
// that a link starts from. The app walks it one step at a time with many().
const links = `select * from (values ('a','b'),('b','a'),('b','c'),('c','b'),('c','d'),('d','c'),('a','e'),('e','a'),('x','y'),('y','x')) t(source, target)`;

const step = async (db, seen, frontier) => {
  const rows = await db.links.from.many(frontier);
  return [...new Set(rows.map((row) => row.target))].filter((node) => !seen.has(node));
};

const within = async (db, start, hops, seen = new Set([start]), frontier = [start]) => {
  if (hops === 0 || frontier.length === 0) return [...seen].sort();
  const next = await step(db, seen, frontier);
  return within(db, start, hops - 1, new Set([...seen, ...next]), next);
};

const distance = async (db, from, to, seen = new Set([from]), frontier = [from], hops = 0) => {
  if (seen.has(to)) return hops;
  if (frontier.length === 0) return null;
  const next = await step(db, seen, frontier);
  return distance(db, from, to, new Set([...seen, ...next]), next, hops + 1);
};

test("an exact search on the links of a node walks a graph", async (t) => {
  const { build, connect } = await setup(t, links);
  await build({ from: exact("source") });
  const reads = [];
  const db = await connect(reads);
  assert.deepEqual((await db.links.from("b")).map((row) => row.target).sort(), ["a", "c"]);
  assert.deepEqual(await within(db, "a", 1), ["a", "b", "e"]);
  assert.deepEqual(await within(db, "a", 2), ["a", "b", "c", "e"]);
  assert.deepEqual(await within(db, "a", 9), ["a", "b", "c", "d", "e"]);
  assert.equal(await distance(db, "a", "d"), 3);
  assert.equal(await distance(db, "a", "a"), 0);
  assert.equal(await distance(db, "a", "x"), null);
});

test("each step of a walk reads the data file once", async (t) => {
  const { build, connect } = await setup(t, links);
  await build({ from: exact("source") });
  const reads = [];
  const db = await connect(reads);
  await db.links.from("a");
  const before = reads.length;
  await within(db, "a", 3);
  assert.equal(reads.length - before, 3);
});
