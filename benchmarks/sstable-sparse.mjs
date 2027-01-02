// Run with node benchmarks/sstable-sparse.mjs after npm run build.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { exact } from "static-db-builder/engine/sstable";
import { local } from "static-db-builder/host/local";
import { parquet } from "static-db-builder/source/parquet";

const dir = await mkdtemp(join(tmpdir(), "sstable-sparse-"));
try {
  await mkdir(join(dir, "node_modules"));
  await symlink(join(import.meta.dirname, ".."), join(dir, "node_modules/static-db-builder"));
  await writeFile(join(dir, "package.json"), '{"type":"module"}');
  const file = join(dir, "rows.parquet");
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    await db.run(`copy (select i::int id, 'k' || lpad((i*2)::varchar,6,'0') as label
      from range(20000) r(i)) to '${file}' (format parquet)`);
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  const output = join(dir, "sdb.generated.ts");
  const folder = join(dir, "data");
  const start = performance.now();
  await buildProject({
    source: parquet({ items: file }), host: { ...local(folder), range: true }, output,
    indexes: { items: { find: exact("label") } }, check: false,
  });
  const buildMs = Math.round(performance.now() - start);
  let indexBytes = 0;
  for (const f of await readdir(folder, { recursive: true, withFileTypes: true }))
    if (f.isFile()) indexBytes += (await stat(join(f.parentPath, f.name))).size;
  const searches = { current: (await import(pathToFileURL(output).href)).search };
  if (process.argv[2]) {
    const baseline = join(dir, "baseline.ts");
    const code = await readFile(output, "utf8");
    const changed = code.replace("static-db-builder/engine/sstable/client", pathToFileURL(process.argv[2]).href);
    assert.notEqual(code, changed);
    await writeFile(baseline, changed);
    searches.baseline = (await import(pathToFileURL(baseline).href)).search;
  }
  const key = (i) => "k" + String(i).padStart(6, "0");
  for (const [name, offsets, hits] of [
    ["hit", [0], 1], ["miss", [1], 0], ["spread", [0, 10000, 20000, 30000], 4],
    ["adjacent", [0, 2, 4, 6], 4],
  ]) {
    const runs = [];
    const queries = Array.from({ length: 1000 }, (_, i) =>
      offsets.map((x) => key(x + (i * 7919 % 4900) * 2)));
    for (const [version, search] of Object.entries(searches)) {
      let reads = 0, bytes = 0;
      const client = await createClient(search, {
        files: async (path) => new Uint8Array(await readFile(join(dir, path))).buffer,
        range: async (path, offset, length) => {
          reads++;
          bytes += length;
          return new Uint8Array((await readFile(join(dir, path))).subarray(offset, offset + length)).buffer;
        },
      });
      const run = async () => {
        for (const keys of queries) assert.equal((await client.items.find.many(keys)).length, hits);
      };
      await run();
      const samples = [];
      runs.push({
        async measure() {
          const before = process.cpuUsage();
          await run();
          const cpu = process.cpuUsage(before);
          samples.push((cpu.user + cpu.system) / 1000);
        },
        report() {
          const cpuMs = samples.sort((a, b) => a - b);
          console.log(JSON.stringify({ name, version, buildMs, indexBytes, reads, bytes, cpuMs }));
        },
      });
    }
    for (let i = 0; i < 9; i++) {
      runs.reverse();
      for (const run of runs) await run.measure();
    }
    for (const run of runs) run.report();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
