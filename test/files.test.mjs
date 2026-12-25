import { workersAssets } from "static-db-builder/host/workers-assets";
import { buildIn, layoutIn, parquetTarget } from "./manifest.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { build } from "static-db-builder/engine/parquet/internals";
import { exact } from "static-db-builder/engine/parquet/client";
import { open } from "static-db-builder/engine/parquet/internals";

test("exact keeps nested values and the input order of ties across Parquet files", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "sdb-files-"));
  const instance = await DuckDBInstance.create(":memory:", { threads: "1" });
  const db = await instance.connect();
  t.after(async () => {
    db.closeSync();
    instance.closeSync();
    await rm(outDir, { recursive: true, force: true });
  });
  const path = (name) => join(outDir, name + ".parquet");
  const sqlPath = (name) => path(name).replaceAll("'", "''");
  const config = (files) => ({
    source: { files, version: "v1" },
    indexes: { labels: exact("label", { key: (q) => q, accept: () => true }) },
    destination: {
      host: workersAssets(),
      pin: { bundled: true },
      path: "data",
      manifest: "index.json",
    },
    outDir,
  });
  // These UTF-8 strings collide even at 4096 buckets (mmh3, seed 0).
  const keys = ["A", "✻", "⩱", "㪿", "㫝", "䳎"];
  // Neither lexical file order nor ascending payload order gives the expected sequence.
  await db.run(`create table items as
    select ['${keys.join("','")}'][case when i >= 39998 then i - 39994 else 1 + i % 3 end] as label, i as shard, i::decimal(15,3) as amount,
      case when i % 4 = 0 then null else [i, null] end as tags,
      {'ok': i % 2 = 0, 'dates': [date '2020-01-01']} as details,
      map(['n'], [i]) as attributes, 'abc'::blob as payload,
      timestamp '2026-12-21 00:00:01.123456' as ts, i::double as ratio,
      i::uinteger as quantity, 'input' as filename
    from range(40000) r(i)`);
  for (const [name, condition] of [
    ["b", ">= 20000"],
    ["a", "< 20000"],
  ]) {
    await db.run(`copy (select * from items where shard ${condition} order by shard desc)
      to '${sqlPath(name)}' (format parquet)`);
  }
  // Each of three keys has over 13,000 rows. A full key exceeds the default budget.
  const input = config([path("b"), path("a")]);
  // Three large and two small keys collide. Only large keys get a dedicated file.
  await build(input);
  const written = JSON.parse(await readFile(join(outDir, "data/index.json"), "utf8"));
  const manifest = layoutIn(written);
  const place = (p) => p.replace("data/", `data/${buildIn(written)}/`);
  const target = parquetTarget(input.destination);
  const buckets = manifest.tables.labels.buckets;
  const original = 1423767502 % buckets;
  assert.deepEqual(
    manifest.large.labels,
    Object.fromEntries(keys.slice(0, 3).map((k, i) => [k, original + (i + 1) * buckets])),
  );
  assert.equal(manifest.ranges, undefined);
  assert.equal(manifest.isolated, undefined);
  const client = open(manifest, target);
  const reads = [];
  const read = async (p) => {
    reads.push(p);
    return (
      await db.runAndReadAll(
        `select distinct label from read_parquet('${join(outDir, place(p)).replaceAll("'", "''")}') order by label`,
      )
    ).getRowObjects();
  };
  for (const key of keys.slice(0, 3)) {
    assert.deepEqual(await client.get(read, "labels", key), [{ label: key }]);
  }
  assert.deepEqual(
    await client.getMany(read, "labels", keys.slice(3)),
    keys.slice(3, 5).map((label) => ({ label })),
  );
  assert.equal(reads.length, 4);
  assert.equal(reads.at(-1), `data/parquet/labels/${original}.parquet`);
  await assert.rejects(
    build({ ...input, destination: { ...input.destination, limits: { maxFile: 65536 } } }),
    /file size budget/,
  );
  const output = sqlPath(place("data/parquet/labels/*"));
  const schema = async (table) =>
    (await db.runAndReadAll(`describe select * from ${table}`))
      .getRowObjects()
      .map(({ column_name, column_type }) => [column_name, column_type]);
  assert.deepEqual(await schema(`read_parquet('${output}')`), await schema("items"));
  const result = await db.runAndReadAll(`
    with expected as (
      select *, row_number() over (partition by label order by shard desc) as pos from items
    ), actual as (
      select * exclude(file_row_number),
        row_number() over (partition by label order by file_row_number) as pos
      from read_parquet('${output}', file_row_number=true)
    )
    select (select count(*) from actual) as total,
      (select count(*) from (from expected except all from actual)) as missing`);
  assert.deepEqual(result.getRowObjects(), [{ total: 40000n, missing: 0n }]);

  await assert.rejects(build(config([])), /missing Parquet files/);
  await db.run(`copy (select * replace (amount::double as amount) from items limit 1)
    to '${sqlPath("other")}' (format parquet)`);
  await assert.rejects(build(config([path("a"), path("other")])), /incompatible Parquet columns/);
});

test("keys that fit alone but not together get separate files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sdb-collisions-"));
  const engine = await DuckDBInstance.create(":memory:");
  const db = await engine.connect();
  t.after(async () => {
    db.closeSync();
    engine.closeSync();
    await rm(dir, { recursive: true, force: true });
  });
  const file = join(dir, "input.parquet");
  // Each key fits alone, but the pair remains too large even after re-encoding.
  await db.run(`copy (select case when i % 5 < 3 then 'A' else '✻' end as label,
    md5(i::varchar) as payload from range(5000) r(i))
    to '${file.replaceAll("'", "''")}' (format parquet, compression zstd)`);
  const config = {
    source: { files: [file], version: "v1" },
    indexes: { labels: exact("label", { key: (q) => q, accept: () => true }) },
    destination: {
      host: workersAssets(),
      pin: { bundled: true },
      path: "data",
      manifest: "index.json",
    },
    outDir: dir,
  };
  await build(config);
  const written = JSON.parse(await readFile(join(dir, "data/index.json"), "utf8"));
  const manifest = layoutIn(written);
  const place = (p) => p.replace("data/", `data/${buildIn(written)}/`);
  // The key with the most rows moves. The other stays in the partition of its hash.
  assert.deepEqual(Object.keys(manifest.large.labels), ["A"]);
  const client = open(manifest, parquetTarget(config.destination));
  const reads = [];
  const read = async (p) => {
    reads.push(p);
    assert.ok((await stat(join(dir, place(p)))).size <= 65536, p);
    return (
      await db.runAndReadAll(
        `select label, count(*)::int as n from read_parquet('${join(dir, place(p)).replaceAll("'", "''")}') group by 1`,
      )
    ).getRowObjects();
  };
  assert.deepEqual(await client.get(read, "labels", "A"), [{ label: "A", n: 3000 }]);
  assert.deepEqual(await client.get(read, "labels", "✻"), [{ label: "✻", n: 2000 }]);
  assert.equal(new Set(reads).size, 2);
});

test("a key left alone in its partition keeps the encoding in which it fits", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sdb-encoding-"));
  const engine = await DuckDBInstance.create(":memory:");
  const db = await engine.connect();
  t.after(async () => {
    db.closeSync();
    engine.closeSync();
    await rm(dir, { recursive: true, force: true });
  });
  const file = join(dir, "input.parquet");
  // Random doubles are larger as Parquet V2 than as V1.
  await db.run(`copy (select case when i % 2 = 0 then 'A' else '✻' end as label,
    (hash(i) % 1000000) / 1e4 as value from range(5000) r(i))
    to '${file.replaceAll("'", "''")}' (format parquet, compression zstd)`);
  await build({
    source: { files: [file], version: "v1" },
    indexes: { labels: exact("label", { key: (q) => q, accept: () => true }) },
    destination: {
      host: workersAssets(),
      pin: { bundled: true },
      path: "data",
      manifest: "index.json",
      limits: { maxReadBytes: 15_000 },
    },
    tables: { labels: { layout: { buckets: 1 } } },
    outDir: dir,
  });
  const written = JSON.parse(await readFile(join(dir, "data/index.json"), "utf8"));
  const manifest = layoutIn(written);
  const place = (p) => p.replace("data/", `data/${buildIn(written)}/`);
  assert.equal(Object.keys(manifest.large.labels).length, 1);
});
