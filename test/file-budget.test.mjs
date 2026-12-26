import { workersAssets } from "static-db-builder/host/workers-assets";
import { engineIn, layoutIn } from "./manifest.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DuckDBInstance } from "@duckdb/node-api";
import { prefix } from "static-db-builder/engine/parquet/client";
import { build } from "static-db-builder/engine/parquet/internals";
import { parquetBuilder } from "../dist/plugins/engine/parquet/builder.js";
import { parquetEngine } from "../dist/plugins/engine/parquet/engine.js";

test("report the tables that the file limit made larger, building the index once", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "sdb-cap-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const source = join(outDir, "input.parquet"),
    work = join(outDir, "queries.jsonl");
  const instance = await DuckDBInstance.create(":memory:"),
    connection = await instance.connect();
  try {
    await connection.run(
      `copy (select md5(i::varchar) as label, i::int as id from range(256) t(i)) to '${source}' (format parquet)`,
    );
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
  const destination = {
    host: workersAssets(),
    path: "data",
    manifest: "meta.json",
    pin: { bundled: true },
    limits: { maxFiles: 3, maxReadBytes: 4096 },
  };
  const config = {
    outDir,
    destination,
    source: { version: "1", files: [source] },
    indexes: { suggest: prefix("labels", "label", { order: ["id"] }) },
  };
  const { fileBudget, engines } = await build(config);
  assert.equal(fileBudget.limit, 3);
  assert.equal(fileBudget.used, 3);
  assert.equal(engines.parquet.directories, 0);
  assert.equal(fileBudget.constrained.labels.planned, 2);
  assert.ok(fileBudget.constrained.labels.requested > 1);
  assert.equal(engines.parquet.allocation.labels, 2);
  await writeFile(work, '"f0"\n"z"\n');
  let answered = 0;
  const result = await build({
    ...config,
    check: { compare: { inputs: [work], reference: false, answer: (db, q) => (answered++, db.suggest(q)) } },
  });
  assert.equal(result.fileBudget.queries, 2);
  assert.deepEqual(result.fileBudget.constrained, fileBudget.constrained);
  // A second index without the limit would answer each query again.
  assert.equal(answered, 2);
});

test("bundled prefix replay rejects an extra directory stage even with byte savings", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "sdb-replay-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const { mkdir, readFile, cp } = await import("node:fs/promises");
  const { checkSearch, local } = await import("../dist/core/queries.js");
  const { plan } = await import("static-db-builder/engine/parquet/internals");
  const source = join(outDir, "input.parquet"),
    work = join(outDir, "q.jsonl");
  const instance = await DuckDBInstance.create(":memory:"),
    conn = await instance.connect();
  try {
    await conn.run(
      `copy (select md5(i::varchar) as label, i::int as id from range(256) t(i)) to '${source}' (format parquet)`,
    );
  } finally {
    conn.closeSync();
    instance.closeSync();
  }
  const destination = {
    host: workersAssets(),
    path: "data",
    manifest: "meta.json",
    pin: { bundled: true },
    limits: { maxReadBytes: 256 },
  };
  const indexes = { suggest: prefix("labels", "label", { order: ["id"] }) };
  const built = await build({
    outDir,
    destination,
    indexes,
    source: { version: "v", files: [source] },
  });
  assert.equal(built.engines.parquet.directories, 1);
  const dir = join(outDir, "data"),
    reference = join(outDir, "old");
  const file = join(dir, "meta.json");
  const raw = await readFile(file, "utf8");
  const manifest = JSON.parse(raw);
  await mkdir(engineIn(reference, manifest), { recursive: true });
  await cp(join(engineIn(dir, manifest), "labels"), join(engineIn(reference, manifest), "labels"), { recursive: true });
  const layout = layoutIn(manifest);
  const [, , pairs] = JSON.parse(
    await readFile(join(engineIn(dir, manifest), "labels/list.0.json"), "utf8"),
  );
  delete layout.directories;
  layout.bounds = { labels: pairs.map(([min, max]) => ({ min, max })) };
  await writeFile(join(reference, "meta.json"), JSON.stringify(manifest));
  await writeFile(work, '"f0"\n"f0"\n');
  const engine = parquetEngine();
  const builder = parquetBuilder({ tables: plan(indexes) });
  const replay = (reference) =>
    checkSearch({ reference, inputs: [work], answer: (db, q) => db.suggest(q) }, local(dir, destination), {
      indexes,
      destination,
      engines: [{ engine, builder }],
      fallback: engine,
    });
  const [cold, warm] = await replay(false);
  assert.deepEqual(cold.byStage, [1, 2]);
  assert.equal(cold.stages, 2);
  assert.equal(warm.stages, 1);
  await assert.rejects(replay(reference), /stages 0/);
});
