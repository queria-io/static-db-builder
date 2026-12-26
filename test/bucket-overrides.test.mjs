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
import { local } from "static-db-builder/host/local";
import { parquet } from "static-db-builder/source/parquet";
import * as engine from "static-db-builder/engine/parquet";
import { buildProject } from "../dist/core/project.js";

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
  await assert.rejects(run(128), /layout\.buckets of lookup: 128 > 127/);
  for (const count of [0, -1, 1.5, NaN, 2147483648])
    await assert.rejects(run(count), /layout of lookup\.buckets must be an integer/);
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

test("layout of a search in sdb.config.ts reaches each of its files and leaves the generated code alone", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "sdb-layout-"));
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  t.after(async () => {
    db.closeSync();
    instance.closeSync();
    await rm(outDir, { recursive: true, force: true });
  });
  const input = join(outDir, "input.parquet");
  await db.run(
    `copy (select 'k' || i as id, 'common ' || md5(i::varchar) as body, 'a' || (i % 8) as area from range(3000) r(i)) to '${input}' (format parquet)`,
  );
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "log", () => {});
  const run = async (name, layouts = {}) => {
    const directory = join(outDir, name);
    const output = join(outDir, "sdb.generated.ts");
    const { engines } = await buildProject({
      source: parquet(input),
      host: local(directory),
      output,
      indexes: {
        items: {
          byId: engine.exact("id", { layout: layouts.byId }),
          text: engine.inverted("body", { tokenize: "trigram", document: "id", filterBy: "area", layout: layouts.text }),
        },
      },
      check: false,
    });
    const layout = layoutIn(JSON.parse(await readFile(join(directory, "manifest.json"), "utf8")));
    return {
      overrides: engines.parquet.bucketOverrides,
      levels: Object.fromEntries(Object.entries(layout.zstd).map(([file, { level }]) => [file, level])),
      code: (await readFile(output, "utf8")).replace(`"path":"${name}"`, ""),
    };
  };
  const rule = await run("rule");
  const set = await run("set", {
    byId: { zstdLevel: 5 },
    text: { dictionary: { buckets: 3, zstdLevel: 6 }, postings: { buckets: 7, zstdLevel: 4 } },
  });
  assert.deepEqual(
    Object.entries(set.overrides).map(([file, { buckets }]) => [file, buckets]).sort(),
    [["items.text.trigram_nfkc_lowercase.rare", 7], ["items.text.trigram_nfkc_lowercase.terms", 3]],
  );
  assert.deepEqual(set.levels, {
    "items.byId": 5,
    "items.text.trigram_nfkc_lowercase.terms": 6,
    "items.text.trigram_nfkc_lowercase.rare": 4,
    // The rows of common terms, split by area.
    "items.text.trigram_nfkc_lowercase.hot": 4,
  });
  assert.deepEqual(Object.keys(rule.levels).sort(), Object.keys(set.levels).sort());
  // Deployed apps keep following the index.
  assert.equal(set.code, rule.code);
});
