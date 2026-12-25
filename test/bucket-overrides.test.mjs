import { workersAssets } from "static-db-builder/host/workers-assets";
import { layoutIn } from "./manifest.mjs";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DuckDBInstance } from "@duckdb/node-api";
import { build } from "static-db-builder/engine/parquet/internals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { table, text } from "static-db-builder";
import { exact, prefix } from "static-db-builder/engine/parquet/client";

test("a hash layout override reports its baseline and remains subject to the build limits", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "sdb-buckets-"));
  const engine = await DuckDBInstance.create(":memory:");
  const db = await engine.connect();
  t.after(async () => {
    db.closeSync();
    engine.closeSync();
    await rm(outDir, { recursive: true, force: true });
  });
  const input = join(outDir, "input.parquet");
  await db.run(
    `copy (select i::varchar as name, md5(i::varchar) as body from range(600) r(i)) to '${input}' (format parquet)`,
  );
  const articles = table({ name: text(), body: text() });
  const config = {
    source: { files: [input], version: "v1" },
    indexes: { lookup: exact(articles.name) },
    destination: {
      host: workersAssets(),
      path: "data",
      manifest: "index.json",
      pin: { bundled: true },
      limits: { maxFiles: 128, maxReadBytes: 8192 },
    },
    outDir,
  };
  const load = async () => JSON.parse(await readFile(join(outDir, "data/index.json"), "utf8"));
  await build(config);
  const defaultBuckets = layoutIn(await load()).tables.lookup.buckets;
  const run = (buckets, indexes = config.indexes) =>
    build({ ...config, indexes, tables: { lookup: { layout: { buckets } } } });
  const warn = t.mock.method(console, "warn", () => {});
  const buckets = defaultBuckets + 1;
  const { engines } = await run(buckets);
  const actual = await load();
  assert.equal(layoutIn(actual).tables.lookup.buckets, buckets);
  assert.deepEqual(engines.parquet.bucketOverrides.lookup, { defaultBuckets, buckets });
  assert.deepEqual(
    warn.mock.calls.map((c) => c.arguments),
    [["SDB bucket override", "lookup", { defaultBuckets, buckets }]],
  );
  await assert.rejects(run(128), /tables.lookup.layout.buckets 128 > 127/);
  for (const count of [0, -1, 1.5, NaN, 2147483648])
    await assert.rejects(run(count), /layout.buckets must be an integer/);
  await assert.rejects(run(1), /lookup byte budget/);
  assert.deepEqual(await load(), actual);
});

test("buckets sets the number of files of a prefix search", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "sdb-buckets-"));
  const engine = await DuckDBInstance.create(":memory:");
  const db = await engine.connect();
  t.after(async () => {
    db.closeSync();
    engine.closeSync();
    await rm(outDir, { recursive: true, force: true });
  });
  const input = join(outDir, "input.parquet");
  await db.run(
    `copy (select lpad(i::varchar, 4, '0') as name, md5(i::varchar) as body from range(6000) r(i)) to '${input}' (format parquet)`,
  );
  const articles = table({ name: text(), body: text() });
  t.mock.method(console, "warn", () => {});
  const run = async (name, tables) => {
    const { search, engines } = await build({
      source: { files: [input], version: "v1" },
      indexes: { suggest: prefix(articles.name) },
      destination: { host: workersAssets(), path: name, manifest: "index.json", pin: { bundled: true } },
      outDir,
      tables,
    });
    const layout = layoutIn(JSON.parse(await readFile(join(outDir, name, "index.json"), "utf8")));
    return { search, files: layout.allocation.suggest, overrides: engines.parquet.bucketOverrides };
  };
  const rule = await run("rule");
  const set = await run("set", { suggest: { layout: { buckets: 3 } } });
  assert.notEqual(rule.files, 3);
  assert.equal(set.files, 3);
  assert.deepEqual(set.overrides.suggest, { defaultBuckets: rule.files, buckets: 3 });
});
