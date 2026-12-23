import { test } from "node:test";
import assert from "node:assert/strict";
import { compare, enforce, scan } from "../dist/core/audit.js";
import { parquetFiles } from "../dist/plugins/engine/parquet/planner/inspect.js";
import { waves, checkReads } from "../dist/core/check.js";
import { DuckDBInstance } from "@duckdb/node-api";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("deployment limits include the manifest", () => {
  const limits = { maxFile: 25 * 1024 ** 2, maxFiles: 95000 };
  const ok = { files: limits.maxFiles, maxFile: limits.maxFile };
  enforce(ok, limits);
  for (const key of Object.keys(ok))
    assert.throws(() => enforce({ ...ok, [key]: ok[key] + 1 }, limits), /budget/);
});
test("missing, extra and modified output fail comparison", () => {
  const a = new Map([["file", "a"]]),
    empty = new Map();
  assert.equal(compare(a, a), 0);
  for (const [x, y] of [
    [a, empty],
    [empty, a],
    [a, new Map([["file", "b"]])],
  ])
    assert.throws(() => compare(x, y), /rebuild mismatch/);
});
test("mixed types across partitions", async () => {
  const root = await mkdtemp(join(tmpdir(), "sdb-schema-"));
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    await mkdir(join(root, "names"));
    for (const [i, type] of ["int", "varchar"].entries())
      await db.run(
        `copy (select 1::${type} as id) to '${root}/names/${i}.parquet' (format parquet)`,
      );
    assert.throws(() => scan(root, "manifest.json", parquetFiles().inspect), /column mismatch/);
  } finally {
    db.closeSync();
    instance.closeSync();
    await rm(root, { recursive: true, force: true });
  }
});
test("a single fan-out cannot hide in aggregate totals", async () => {
  const normal = { answer: "ok", stages: 2, reads: 2, bytes: 100 };
  const base = Array(641).fill(normal);
  const expanded = await waves(
    async (read) => {
      await read("dictionary");
      await Promise.all(Array.from({ length: 64 }, (_, i) => read("filtered/" + i)));
      return "ok";
    },
    async () => [],
  );
  assert.equal(expanded.reads, 65);
  assert.equal(expanded.stages, 2);
  const trial = [{ ...normal, ...expanded }, ...base.slice(1)];
  assert.throws(() => checkReads(base, trial), /reads spike/);
  assert.throws(() => checkReads(base, trial, [0]), /sentinel/);
  assert.throws(
    () => checkReads(base, [{ ...normal, bytes: 106 }, ...base.slice(1)], [0]),
    /bytes budget/,
  );
});
