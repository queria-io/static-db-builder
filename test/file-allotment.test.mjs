import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DuckDBInstance } from "@duckdb/node-api";
import { prefix as sorted } from "static-db-builder/engine/parquet/client";
import { lookup } from "static-db-builder/engine/parquet/internals";
import { buildProject } from "static-db-builder/build";
import { build } from "static-db-builder/engine/parquet/internals";
import { exact, inverted, prefix } from "static-db-builder/engine/parquet";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { parquet } from "static-db-builder/source/parquet";

const rows = { large: 16000, twin: 16000, medium: 3000, small: 100, tiny: 10, bulk: 8000, few: 50 };
// Tables with a filter column, and terms that most rows share.
const filtered = new Set(["bulk", "few"]);

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "sdb-allotment-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const instance = await DuckDBInstance.create(":memory:"),
    connection = await instance.connect();
  const files = {};
  try {
    for (const [name, count] of Object.entries(rows)) {
      files[name] = join(dir, name + ".parquet");
      await connection.run(
        `copy (select 'k' || i as id, ${filtered.has(name) ? "'common ' || md5(i::varchar) as label, 'a' || (i % 64) as area" : "md5(i::varchar) as label"} from range(${count}) t(i)) to '${files[name]}' (format parquet)`,
      );
    }
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
  let runs = 0;
  return async (names, maxFiles, { search = exact("id"), searches = {} } = {}) => {
    const outDir = join(dir, String(runs++));
    const { fileBudget, engines } = await buildProject({
      source: parquet(files),
      host: { ...workersAssets({ directory: join(outDir, "data") }), maxFiles, reserveFiles: 0 },
      output: join(outDir, "sdb.generated.ts"),
      indexes: Object.fromEntries(names.map((name) => [name, { byId: searches[name] ?? search }])),
      check: false,
    });
    return { constrained: fileBudget.constrained, files: engines.parquet.allocation };
  };
}

test("the declaration order does not take files from a large table", async (t) => {
  const run = await setup(t);
  const orders = [
    ["large", "small", "tiny"],
    ["tiny", "small", "large"],
  ];
  const free = await run(orders[0], 1000);
  assert.ok(free.files["large.byId"] >= 32);
  // Two more files hold the small tables, and one the manifest.
  for (const names of orders) assert.deepEqual(await run(names, free.files["large.byId"] + 3), free);
  // Without room for every table, the largest one gives way.
  for (const names of orders) {
    const short = await run(names, free.files["large.byId"] + 2);
    assert.deepEqual(Object.keys(short.constrained), ["large.byId"]);
    assert.equal(short.files["small.byId"], free.files["small.byId"]);
  }
});

test("tables of equal demand share the files the same way in any order", async (t) => {
  const run = await setup(t);
  const short = await run(["large", "twin"], 50);
  assert.equal(Object.keys(short.constrained).length, 1);
  assert.deepEqual(await run(["twin", "large"], 50), short);
});

test("a prefix table gets the files that smaller tables leave", async (t) => {
  const run = await setup(t);
  const search = prefix("id");
  const free = await run(["large", "small"], 40, { search });
  assert.deepEqual(free.constrained, {});
  assert.deepEqual(await run(["small", "large"], 40, { search }), free);
});

test("a bucket override counts as the demand of its table", async (t) => {
  const run = await setup(t);
  const searches = { medium: exact("id", { layout: { buckets: 40 } }) };
  for (const names of [
    ["large", "medium"],
    ["medium", "large"],
  ]) {
    const { constrained, files } = await run(names, 76, { searches });
    assert.deepEqual(constrained, {});
    assert.ok(files["medium.byId"] > 32);
  }
});

test("a split by filter value gets the files that smaller splits leave", async (t) => {
  const run = await setup(t);
  const search = inverted("label", { filterBy: "area" });
  const first = await run(["bulk", "few"], 200, { search });
  assert.deepEqual(first.constrained, {});
  assert.deepEqual(await run(["few", "bulk"], 200, { search }), first);
});

test("an auxiliary lookup gets the files that smaller lookups leave", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "sdb-allotment-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const catalog = join(outDir, "source.db");
  const instance = await DuckDBInstance.create(catalog),
    connection = await instance.connect();
  try {
    await connection.run(`create table labels as select 'a' as label;
      create table codes as select 'k' || i as id, md5(i::varchar) as label from range(16000) t(i);
      create table marks as select 'k' || i as id, md5(i::varchar) as label from range(100) t(i)`);
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
  const run = async (names) => {
    const { fileBudget, engines } = await build({
      source: { catalog, version: "1" },
      schema: "main",
      table: "labels",
      indexes: { labels: sorted("labels", "label", { order: ["label"] }) },
      auxiliary: Object.fromEntries(names.map((name) => [name, lookup("id", { order: ["id"] })])),
      destination: {
        host: workersAssets(),
        path: "data",
        manifest: "v.json",
        pin: { bundled: true },
        limits: { maxFiles: 40 },
      },
      outDir,
    });
    return { constrained: fileBudget.constrained, files: engines.parquet.allocation };
  };
  const first = await run(["codes", "marks"]);
  assert.deepEqual(first.constrained, {});
  assert.equal(first.files.codes, 32);
  assert.deepEqual(await run(["marks", "codes"]), first);
});
