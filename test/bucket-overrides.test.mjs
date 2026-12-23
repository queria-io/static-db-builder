import { workersAssets } from "static-db-builder/host/workers-assets";
import { layoutIn } from "./manifest.mjs";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DuckDBInstance } from "@duckdb/node-api";
import { build } from "static-db-builder/build";
import { test } from "node:test";
import assert from "node:assert/strict";
import { exact, prefix, table, text } from "static-db-builder";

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
  await assert.rejects(
    run(2, { lookup: prefix(articles.name) }),
    /requires an automatically partitioned hash table/,
  );
  await assert.rejects(run(1), /lookup byte budget/);
  assert.deepEqual(await load(), actual);
});
