import { workersAssets } from "static-db-builder/host/workers-assets";
import { layoutIn } from "./manifest.mjs";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DuckDBInstance } from "@duckdb/node-api";
import { build } from "static-db-builder/engine/parquet/internals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { lookupPlan } from "../dist/plugins/engine/parquet/planner/optimizer.js";
import { exact } from "static-db-builder/engine/parquet/client";
import { plan, layoutOf, verifyLayout } from "static-db-builder/engine/parquet/internals";

test("byte planning respects the remaining slots and the individual file budget", () => {
  const kib = 1024;
  assert.deepEqual(lookupPlan(0, 100, 25 * 1024 ** 2), { buckets: 1, partial: false });
  assert.deepEqual(lookupPlan(16 * kib, 100, 25 * 1024 ** 2), { buckets: 1, partial: false });
  assert.deepEqual(lookupPlan(16 * kib + 1, 2, 25 * 1024 ** 2), { buckets: 2, partial: false });
  assert.deepEqual(lookupPlan(16 * kib + 1, 1, 25 * 1024 ** 2), { buckets: 1, partial: true });
  assert.equal(lookupPlan(16 * kib, 100, 8 * kib).buckets, 4);
  assert.equal(lookupPlan(16 * kib, 100, 25 * 1024 ** 2, 8 * kib).buckets, 8);
  assert.throws(() => lookupPlan(10, 0, 100));
});

test("automatic lookup takes counts from each manifest but still checks the key", () => {
  const target = {
    host: workersAssets(),
    path: "data",
    manifest: "index.json",
    pin: { bundled: true },
  };
  const tables = plan({ labels: exact("label", { key: (q) => q, accept: () => true }) });
  assert.throws(() => layoutOf(tables, "v", target));
  for (const buckets of [1, 16]) {
    const manifest = layoutOf({ labels: { ...tables.labels, buckets } }, "v", target);
    assert.equal(verifyLayout(tables, manifest, target), "v");
    manifest.tables.labels.key = "other";
    assert.throws(() => verifyLayout(tables, manifest, target), /incompatible index/);
  }
});

test("equal row counts can choose different layouts, with a legacy override", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-bytes-"));
  const engine = await DuckDBInstance.create(":memory:");
  const db = await engine.connect();
  t.after(async () => {
    db.closeSync();
    engine.closeSync();
    await rm(root, { recursive: true, force: true });
  });
  const buildCount = async (expr, options = {}) => {
    const path = join(root, "input.parquet");
    await db.run(
      `copy (select i::varchar as label,${expr} as payload from range(50000) r(i)) to '${path.replaceAll("'", "''")}' (format parquet,compression zstd)`,
    );
    await build({
      source: { files: [path], version: "v1" },
      indexes: { labels: exact("label", { key: (q) => q, accept: () => true, ...options }) },
      destination: {
        host: workersAssets(),
        path: "data",
        manifest: "index.json",
        pin: { bundled: true },
      },
      outDir: root,
    });
    const manifest = JSON.parse(await readFile(join(root, "data/index.json"), "utf8"));
    return layoutIn(manifest).tables.labels.buckets;
  };
  const small = await buildCount("'x'");
  assert.ok((await buildCount("sha256(i::varchar)")) > small);
  assert.equal(await buildCount("'x'", { rows: 50000 }), 64);
});

test("batch targets use the derived size and fit the remaining file slots", async () => {
  const { batchPlan } = await import("../dist/plugins/engine/parquet/planner/optimizer.js");
  const limits = { maxFile: 25 * 1024 ** 2, maxFiles: 95000, maxReadBytes: 65536 };
  assert.equal(batchPlan(65536, 32, limits, 1).buckets, 8);
  assert.equal(batchPlan(65536, 32, limits, 8).buckets, 16);
  assert.equal(batchPlan(65536, 7, limits, 8).buckets, 4);
  assert.throws(() => batchPlan(65536, 0, limits, 1));
});
