import { workersAssets } from "static-db-builder/host/workers-assets";
import { test } from "node:test";
import assert from "node:assert/strict";
import { limitsOf } from "../dist/core/limits.js";
import { filterPlan } from "../dist/plugins/engine/parquet/planner/optimizer.js";
import { layoutOf, plan, verifyLayout } from "static-db-builder/engine/parquet/internals";

const destination = {
  host: workersAssets(),
  path: "data",
  manifest: "meta.json",
  pin: { bundled: true },
};

test("filter buckets follow measured bytes, distinct values, file limits and NULL slots", () => {
  const limits = limitsOf(destination);
  const stats = { bytes: 1 << 20, largest: 1 << 19, groups: 8, nullGroups: 1, values: 255 };
  assert.deepEqual(filterPlan(stats, 65, limits), { requested: 8, buckets: 8 });
  assert.deepEqual(filterPlan(stats, 64, limits), { requested: 8, buckets: 4 });
  assert.equal(filterPlan({ ...stats, values: 3 }, 65, limits).buckets, 2);
  assert.equal(filterPlan({ ...stats, bytes: 2 << 20 }, 256, limits).buckets, 16);
  assert.equal(filterPlan(stats, 256, { ...limits, maxReadBytes: 32768 }).buckets, 16);
  assert.equal(filterPlan(stats, 257, { ...limits, maxFile: 32768 }).buckets, 32);
  assert.equal(filterPlan({ ...stats, values: 0, groups: 0 }, 1, limits).buckets, 1);
});

test("the same declaration can read both fixed and automatically sized filter tables", () => {
  const tables = plan({
    tags: { tables: () => ({ tags: { by: "key", key: "tag", filterBy: "language", order: [] } }) },
  });
  assert.equal(tables["tags.hot"].buckets, "auto");
  for (const buckets of [1, 8, 64]) {
    const manifest = layoutOf(tables, "v1", destination, (name) => name === "tags.hot" ? buckets : 1);
    assert.equal(verifyLayout(tables, manifest, destination), "v1");
    manifest.tables["tags.hot"].buckets *= 2;
    assert.throws(() => verifyLayout(tables, manifest, destination), /unknown filtered hash/);
  }
});
