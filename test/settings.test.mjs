import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import * as parquetEngine from "static-db-builder/engine/parquet";
import { exact as sstableExact } from "static-db-builder/engine/sstable";
import { grid } from "static-db-builder/engine/zarr";
import { japanese } from "static-db-builder/engine/pagefind/japanese";
import { nearest } from "static-db-builder/engine/vector";
import { pagefind } from "static-db-builder/engine/pagefind";
import { pmtiles } from "static-db-builder/engine/pmtiles";
import { sqlite } from "static-db-builder/engine/sqlite";
import { gcs } from "static-db-builder/host/gcs";
import { objectStorage } from "static-db-builder/host/object-storage";
import { local } from "static-db-builder/host/local";
import { r2 } from "static-db-builder/host/r2";
import { s3 } from "static-db-builder/host/s3";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { csv } from "static-db-builder/source/csv";
import { fdl } from "static-db-builder/source/fdl";
import { folder } from "static-db-builder/source/folder";
import { parquet } from "static-db-builder/source/parquet";

const { all, contains, covers, exact, inverted, prefix, query, sql } = parquetEngine;
const bucket = { bucket: "b" };
const articles = { fields: ["body"], select: ["id"], language: "ja" };

test("every function of the config rejects a setting that it does not have", () => {
  const cases = {
    exact: [(o) => exact("id", o), { order: ["id"], layout: { buckets: 4 } }],
    prefix: [(o) => prefix("id", o), { order: ["id"], normalize: [], layout: { fileList: "whole" } }],
    covers: [(o) => covers("g", o), { level: 12, layout: {} }],
    contains: [(o) => contains("t", o), { filterBy: "z", document: "id", normalize: ["nfkc"], tokenize: "trigram", order: [], layout: {}, select: ["id"], position: "at" }],
    inverted: [(o) => inverted("t", o), { access: { termsPerQuery: 4 } }],
    all: [all, { order: ["id"] }],
    query: [query, { order: ["id"] }],
    sql: [sql, undefined],
    "exact() of static-db-builder/engine/sstable": [(o) => sstableExact("id", o), { zstdLevel: 7 }],
    nearest: [(o) => nearest("v", o), { metric: "euclidean" }],
    sqlite: [sqlite, { indexes: [["id"]] }],
    grid: [(o) => grid("h", o), { axes: ["y"], chunks: [4], maxCells: 9 }],
    pmtiles: [(o) => pmtiles("n", o), { file: "f", from: ".", sha256: "s", metadata: { spec: "a/1" } }],
    pagefind: [pagefind, { ...articles, filterBy: ["z"], ranking: { pageLength: 0.5 } }],
    japanese: [japanese, { readings: false, aliases: {} }],
    local: [(o) => local("./x", o), { versioned: true }],
    workersAssets: [workersAssets, { directory: "./x" }],
    objectStorage: [objectStorage, undefined],
    r2: [r2, { ...bucket, accountId: "a", jurisdiction: "eu", prefix: "p/" }],
    s3: [s3, { ...bucket, region: "x", endpoint: "https://example.com", prefix: "p/" }],
    gcs: [gcs, { ...bucket, endpoint: "https://example.com", prefix: "p/" }],
    csv: [(o) => csv("./a.csv", o), { types: { id: "INTEGER" }, snapshotDir: "x" }],
    parquet: [(o) => parquet("./a.parquet", o), { snapshotDir: "x" }],
    folder: [(o) => folder("./a", o), { snapshotDir: "x" }],
    fdl: [(o) => fdl("https://example.com", o), { version: "1", schema: "main" }],
  };
  for (const [name, [call, settings]] of Object.entries(cases)) {
    call(settings);
    assert.throws(
      () => call({ ...settings, prefx: "a" }),
      (error) => error.message.startsWith(name) && /unknown setting prefx\. /.test(error.message),
      name,
    );
  }
  assert.throws(() => prefix("id", { limt: 5 }), {
    message: "prefix(): unknown setting limt. Use one of: order, layout, normalize",
  });
  assert.throws(() => sql({ foo: 1 }), { message: "sql(): unknown setting foo. It takes no settings" });
  assert.throws(() => pagefind({ ...articles, ranking: { pageLenght: 1 } }), /ranking: unknown setting pageLenght/);
  assert.throws(() => exact("id", null), /settings must be an object/);
  // A setting left undefined, as in { order: test ? ["id"] : undefined }, is not a mistake.
  exact("id", { ordr: undefined });
});

test("csv() takes types by table when the tables have names", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sdb-types-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const items = join(dir, "items.csv");
  const shops = join(dir, "shops.csv");
  await writeFile(items, "id,code\na,1\n");
  await writeFile(shops, "id,name\n1,x\n");
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  t.after(() => {
    db.closeSync();
    instance.closeSync();
  });
  const kinds = async (input, types) => {
    const source = csv(input, { types, snapshotDir: join(dir, "cache") });
    const { tables } = await source.snapshot({ db, table: typeof input === "string" ? undefined : "items", requested: [] });
    return Object.fromEntries(
      Object.entries(tables).map(([name, { schema }]) => [name, schema.map((c) => c.type)]),
    );
  };
  assert.deepEqual(await kinds({ items, shops }, { items: { code: "INTEGER" }, shops: { id: "BIGINT" } }), {
    items: ["VARCHAR", "INTEGER"],
    shops: ["BIGINT", "VARCHAR"],
  });
  assert.deepEqual(await kinds(items, { code: "INTEGER" }), { input: ["VARCHAR", "INTEGER"] });
  await assert.rejects(kinds({ items, shops }, { code: "INTEGER" }), /write types by table.*Check code/);
  await assert.rejects(kinds({ items, shops }, { item: { code: "INTEGER" } }), /Check item/);
  await assert.rejects(kinds(items, { items: { code: "INTEGER" } }), /write the type of items as a DuckDB type/);
});
