import { workersAssets } from "static-db-builder/host/workers-assets";
import { buildIn, engineIn, manifestOf, parquetTarget, testRevision } from "./manifest.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { labelColumns, labelFile } from "./parquet-file.mjs";
import { layoutOf } from "../dist/parquet-internals.js";
import { checkExact } from "../dist/core/check.js";
import { checkSearch, local } from "../dist/core/queries.js";
import { parquetBuilder } from "../dist/plugins/engine/parquet/builder.js";
import { parquetEngine } from "../dist/plugins/engine/parquet/engine.js";

const destination = {
  host: workersAssets(),
  path: "db/2026",
  manifest: "meta.json",
  pin: { bundled: true },
};
const tables = {
  labels: { kind: "plain", order: [] },
  extra: { kind: "plain", order: [] },
};
const columns = {
  labels: labelColumns,
  extra: labelColumns,
};
const text = { label: { kind: "text", nullable: true } };
const typed = { columns, logical: { labels: text, extra: text } };
const target = parquetTarget(destination);
const metadata = { ...layoutOf(tables, "v1", target), ...typed };
/** The Parquet tables alone, as a check of one release sees them. */
function release(auxiliary) {
  const engine = parquetEngine({ auxiliary });
  const builder = parquetBuilder({ tables: auxiliary, columns });
  return { indexes: {}, destination, engines: [{ engine, builder }], fallback: engine };
}
const rows = (label, extra) => labelFile([label], extra);

// prepare runs once per version, reference first. The test uses that order to
// make the candidate read more; an application answers the same way on both.
function sides() {
  let opened = 0;
  return async () => (++opened % 2 === 1 ? "reference" : "candidate");
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "sdb-query-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const reference = join(root, "old");
  const directory = join(root, "new");
  const file = join(directory, buildIn({ revision: testRevision }), "parquet/labels.parquet");
  const manifest = manifestOf(metadata);
  const inputs = [join(root, "first.jsonl"), join(root, "second.jsonl")];
  for (const dir of [reference, directory]) {
    await mkdir(engineIn(dir, manifest), { recursive: true });
    await writeFile(join(dir, destination.manifest), JSON.stringify(manifest));
    await writeFile(join(engineIn(dir, manifest), "labels.parquet"), await rows("A"));
    await writeFile(join(engineIn(dir, manifest), "extra.parquet"), await rows("X"));
  }
  await writeFile(inputs[0], "0\n".repeat(100));
  await writeFile(inputs[1], "1\n");
  const check = {
    reference,
    inputs,
    prepare: sides(),
    async answer(db, q, side) {
      // The extra read runs in the same stage, so only reads and bytes grow.
      const [found] = await Promise.all([
        db.labels.all(),
        q && side === "candidate" ? db.extra.all() : null,
      ]);
      return found;
    },
  };
  const run = () => checkSearch(check, local(directory, release(tables).destination), release(tables));
  return { reference, file, check, run };
}

test("query groups protect individual reads, bytes and answers on the same input version", async (t) => {
  const { file, check, run } = await fixture(t);
  await assert.rejects(run(), /sentinel 100: .*reads budget/);
  check.inputs.pop();
  await run();
  await writeFile(file, await rows("A", 100));
  await assert.rejects(run(), /bytes budget/);
  await writeFile(file, await rows("B"));
  await assert.rejects(run(), /answer 0/);
  await writeFile(check.inputs[0], "");
  await assert.rejects(run(), /empty query group/);
});

test("version and schema checks run before opening either reader", async (t) => {
  const { reference, check, run } = await fixture(t);
  check.prepare = async () => assert.fail("opened a mismatched index");
  const file = join(reference, destination.manifest);
  await writeFile(file, JSON.stringify(manifestOf({ ...metadata, version: "v0" })));
  await assert.rejects(run(), /reference version mismatch/);
  await writeFile(file, JSON.stringify(manifestOf({ ...metadata, columns: { labels: [] } })));
  await assert.rejects(run(), /incompatible columns/);
});

test("automatic exact checks every answer and the total and nearest-rank p95 of each metric", () => {
  const row = { answer: "same", reads: 1, stages: 1, bytes: 1 };
  for (const key of ["reads", "stages", "bytes"]) {
    const low = Array(18).fill(row);
    const high = (n) => ({ ...row, [key]: n });
    const base = [...low, row, high(9)];
    checkExact(base, [high(9), ...low, row]);
    assert.throws(() => checkExact(base, [...low, row, high(10)]), new RegExp(key + " total"));
    assert.throws(() => checkExact(base, [...low, high(2), high(3)]), new RegExp(key + " p95"));
  }
  assert.throws(() => checkExact([row], [{ ...row, answer: "changed" }]), /answer 0/);
});

test("automatic batch keeps the sentinel guard when total and p95 are unchanged", async (t) => {
  const { file, check, reference } = await fixture(t);
  const dir = join(file, "../../..");
  const indexes = {
    labels: { kind: "hash", key: "label", buckets: "auto", batchSize: 1, order: [] },
    extra: tables.extra,
  };
  const manifest = manifestOf({ ...layoutOf(indexes, "v1", target, () => 1), ...typed });
  for (const root of [dir, reference]) {
    await writeFile(join(root, destination.manifest), JSON.stringify(manifest));
    await mkdir(join(engineIn(root, manifest), "labels"), { recursive: true });
    await writeFile(join(engineIn(root, manifest), "labels/0.parquet"), await rows("A"));
  }
  check.answer = async (db, q, side) => {
    const more = (q === 1 && side === "candidate") || (q === 2 && side === "reference");
    const [found] = await Promise.all([db.labels.get("A"), more ? db.extra.all() : null]);
    return found;
  };
  await writeFile(check.inputs[0], "0\n2\n");
  await assert.rejects(checkSearch(check, local(dir, release(indexes).destination), release(indexes)), /sentinel 2/);
});
