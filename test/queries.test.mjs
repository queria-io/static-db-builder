import { workersAssets } from "static-db-builder/host/workers-assets";
import { buildIn, engineIn, manifestOf, parquetTarget, testRevision } from "./manifest.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { labelColumns, labelFile } from "./parquet-file.mjs";
import { layoutOf } from "../dist/parquet-internals.js";
import { checkExact } from "../dist/core/check.js";
import { compareSearch } from "../dist/core/compare.js";
import { assertCheck, checkSearch, local } from "../dist/core/queries.js";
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

test("a check without a reference needs a host that keeps versions", async (t) => {
  const { check, run } = await fixture(t);
  delete check.reference;
  await assert.rejects(run(), /Set check\.compare\.reference to the previous index, or to false/);
  for (const [extra, message] of [
    [{ maxChanged: 10 }, /maxChanged must be a number from 0 to 1/],
    [{ maxChanged: 0.1, reference: "old" }, /Remove check\.compare\.reference/],
    [{ maxGrowth: -1 }, /maxGrowth must be a number of at least 0/],
  ])
    assert.throws(() => assertCheck({ compare: { ...check, ...extra } }), message);
});

test("two versions are held to each limit on its own", async (t) => {
  const { check, reference } = await fixture(t);
  const target = release(tables);
  const directory = join(reference, "../new");
  const open = async (dir, sourceVersion) => ({
    files: local(dir, destination),
    manifest: {
      ...JSON.parse(await readFile(join(dir, destination.manifest), "utf8")),
      ...(sourceVersion && { sourceVersion }),
    },
  });
  const [from, to, newer] = [await open(reference), await open(directory), await open(directory, "v2")];
  const input = check.inputs[1];
  const run = (answer, { now = to, ...rest } = {}) =>
    compareSearch({ inputs: [input], prepare: sides(), answer, ...rest }, from, now, target);

  // One more read in the same stage, so only the number of reads and bytes grows.
  const wide = (db, q, side) =>
    Promise.all([db.labels.all(), side === "candidate" && db.extra.all()]).then(([rows]) => rows);
  const { problems } = await run(wide);
  assert.deepEqual(problems.map((p) => p.split(" ")[0]), ["reads", "bytes"]);
  assert.deepEqual((await run(wide, { maxGrowth: 1 })).problems, []);

  const deep = async (db, q, side) => {
    const rows = await db.labels.all();
    if (side === "candidate") await db.extra.all();
    return rows;
  };
  assert.deepEqual((await run(deep, { maxGrowth: 1 })).problems, [
    "1 query with the same answer needed more round trips",
  ]);
  // Another answer may need them.
  const other = async (...args) => [await deep(...args), args[2]];
  assert.deepEqual((await run(other, { maxGrowth: 1, now: newer })).problems, []);

  const named = async (db, q, side) => (await db.labels.all(), side);
  assert.deepEqual((await run(named)).problems, ["1 answer changed, but the source data did not"]);
  assert.deepEqual((await run(named, { now: newer })).problems, []);
  assert.match((await run(named, { now: newer, maxChanged: 0.5 })).problems[0], /^100% of the answers/);

  // A row that only the new version has.
  const missing = async (db, q, side) => (side === "candidate" ? { id: 2 } : undefined);
  assert.deepEqual((await run(missing, { now: newer })).changed, [
    { query: "1", before: "undefined", after: '{"id":2}' },
  ]);

  // An app that hides a failed read must not turn it into an answer.
  const broken = { ...from, files: async () => Promise.reject(Error("offline")) };
  const hidden = (db) => db.labels.all().catch(() => []);
  await assert.rejects(
    compareSearch({ inputs: [input], answer: hidden }, broken, newer, target),
    /offline/,
  );
});

test("a check that forgets to return its answers fails", async (t) => {
  const { check, run } = await fixture(t);
  check.reference = null;
  check.answer = async (db) => void (await db.labels.all());
  await assert.rejects(run(), /returned undefined for every query/);
});
