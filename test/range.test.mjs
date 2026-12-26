import { objectStorage } from "static-db-builder/host/object-storage";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { engineIn, layoutIn, manifestOf, parquetTarget } from "./manifest.mjs";
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { test } from "node:test";
import assert from "node:assert/strict";
import { build, check } from "static-db-builder/engine/parquet/internals";
import { exact } from "static-db-builder/engine/parquet/client";
import { open } from "static-db-builder/engine/parquet/internals";
import { labelColumns, labelFile } from "./parquet-file.mjs";
import { waves } from "static-db-builder/check";

test("file budget packs sorted groups and reads a boundary key in a single range", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "range-db-"));
  const engine = await DuckDBInstance.create(":memory:");
  const db = await engine.connect();
  t.after(async () => {
    db.closeSync();
    engine.closeSync();
    await rm(dir, { recursive: true, force: true });
  });
  const file = join(dir, "input.parquet");
  await db.run(
    `copy (select case when i<3000 then 'A' when i<11000 then 'B'||lpad(i::varchar,6,'0') when i<12000 then '𠮷' else '葛' end as label, i::int as n from range(13000) r(i)) to '${file}' (format parquet)`,
  );
  const destination = {
    host: objectStorage(),
    path: "d",
    manifest: "m.json",
    pin: { version: "one" },
    limits: { maxFiles: 2 },
  };
  const config = {
    source: { files: [file], version: "one" },
    outDir: dir,
    destination,
    indexes: { labels: exact("label", { key: (q) => q, accept: () => true }) },
  };
  await build(config);
  const manifestFile = join(dir, "d/m.json");
  const raw = await readFile(manifestFile, "utf8");
  const manifest = JSON.parse(raw);
  const layout = layoutIn(manifest);
  const target = parquetTarget(destination);
  assert.throws(
    () => open(layout, { ...target, host: workersAssets() }),
    /does not support range/,
  );
  const path = "d/parquet/labels/0.parquet";
  const { groups } = layout.ranges.labels[0];
  assert.ok(groups.length > 2);
  assert.equal(groups[0].min, "A");
  assert.equal(groups[1].min, "A");
  const data = await readFile(join(dir, path));
  const whole = async () => assert.fail("whole file");
  const calls = [];
  const range = async (p, start, length) => {
    assert.equal(p, path);
    calls.push([start, length]);
    return new Uint8Array(data.subarray(start, start + length)).buffer;
  };
  const client = open(layout, target);
  const { answer, stages, reads } = await waves(
    (read) => client.get(read, "labels", "A"),
    whole,
    range,
  );
  assert.equal(stages, 1);
  assert.equal(reads, 1);
  assert.deepEqual(
    answer.map((r) => r.n),
    Array.from({ length: 3000 }, (_, i) => i),
  );
  assert.deepEqual(calls, [
    [groups[0].offset, groups[1].offset + groups[1].length - groups[0].offset],
  ]);
  assert.ok(calls[0][1] < data.length);
  const named = await createClient(config, { manifest, files: whole, range });
  assert.deepEqual(await named.labels("A"), answer);
  assert.deepEqual(calls.pop(), calls[0]);
  const reader = open(layout, target, range);
  const multi = await reader.getMany(whole, "labels", ["A", "A", "𠮷"]);
  assert.equal(multi.length, 4000);
  assert.equal(calls.length, 3);
  assert.equal((await reader.get(whole, "labels", "𠮷")).length, 1000);
  assert.equal((await reader.get(whole, "labels", "葛")).length, 1000);
  assert.deepEqual(await reader.get(whole, "labels", "Z"), []);
  await assert.rejects(
    open(layout, target, async () => new ArrayBuffer(1)).get(whole, "labels", "A"),
    { code: "SDB_READ_FAILED" },
  );
  await assert.rejects(client.get(whole, "labels", "A"), /range reader/);
  const workload = join(dir, "queries.jsonl");
  await writeFile(workload, '"A"\n');
  const query = { reference: false, inputs: [workload], answer: (db, q) => db.labels(q) };
  await check({ ...config, check: { compare: query } });
  // Replaying two independent lookups can exceed a single lookup's cap.
  const twice = {
    ...query,
    answer: (db, q) => Promise.all([db.labels(q), db.labels(q)]),
  };
  await check({
    ...config,
    check: { compare: twice },
    destination: { ...destination, limits: { maxReadBytes: calls[0][1] } },
  });
  await assert.rejects(
    build({
      ...config,
      destination: { ...destination, limits: { maxFiles: 2, maxReadBytes: 100 } },
    }),
    /lookup byte budget/,
  );
  assert.equal(await readFile(manifestFile, "utf8"), raw);
  // A range spanning several groups may exceed the budget only for the key alone.
  const single = join(dir, "one.parquet");
  await db.run(
    `copy (select 'A' as label, i::int as n from range(10000) r(i)) to '${single}' (format parquet)`,
  );
  await build({
    ...config,
    source: { files: [single], version: "two" },
    destination: {
      ...destination,
      pin: { version: "two" },
      limits: { maxFiles: 2, maxReadBytes: 100 },
    },
  });
  const next = layoutIn(JSON.parse(await readFile(manifestFile, "utf8")));
  assert.ok(next.ranges.labels[0].groups.length > 1);
  const result = await waves(
    (read) => open(next, { ...target, pin: { version: "two" } }).get(read, "labels", "A"),
    whole,
    async (p, start, length) => {
      assert.ok(length > 100);
      return new Uint8Array((await readFile(join(dir, p))).subarray(start, start + length)).buffer;
    },
  );
  assert.equal(result.answer.length, 10000);
  assert.equal(result.reads, 1);
});

test("automatic lookup compares the distribution without capping a query as a single key", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "range-queries-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const destination = {
    host: workersAssets(),
    path: "data",
    manifest: "m.json",
    pin: { bundled: true },
  };
  const manifest = manifestOf({
    version: "v1",
    tables: {
      labels: {
        key: "label",
        kind: "hash",
        hash: "bucket[1]",
        buckets: 1,
      },
    },
    columns: { labels: labelColumns },
    logical: { labels: { label: { kind: "text", nullable: true } } },
  });
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(engineIn(join(root, "data"), manifest), "labels"), { recursive: true });
  await writeFile(join(root, "data/m.json"), JSON.stringify(manifest));
  // Every query reads the same empty bucket. Its size in bytes is the metric.
  const empty = (n) => labelFile([], n);
  await writeFile(join(engineIn(join(root, "data"), manifest), "labels/0.parquet"), await empty(3));
  const workload = join(root, "q.jsonl");
  await writeFile(workload, '"a"\n"b"\n"c"');
  const sizes = [3, 4, 2];
  let served = 0;
  const config = {
    outDir: root,
    destination,
    source: { files: [], version: "v1" },
    indexes: { labels: exact("label", { key: (q) => q, accept: () => true }) },
    check: { compare: {
      reference: async () => {
        served = 0;
        return {
          manifest,
          read: async () => Uint8Array.from(await empty(sizes[served++])).buffer,
        };
      },
      inputs: [workload],
      answer: (db, q) => db.labels(q),
    } },
  };
  // [3, 4, 2] → [3, 3, 3]: the last query grows, the total and p95 do not.
  await check(config);
  await writeFile(join(engineIn(join(root, "data"), manifest), "labels/0.parquet"), await empty(4));
  await assert.rejects(check(config), /bytes total/);
});
