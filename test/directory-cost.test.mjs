import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeDirectory } from "../dist/plugins/search/parquet/planner/directory-build.js";

const entries = Array.from({ length: 2048 }, (_, i) => {
  const key = String(i).padStart(5, "0");
  return { min: key, max: key };
});
const plan = (opts, slots = 5000) =>
  encodeDirectory(entries, "version", 25 * 1024 ** 2, slots, opts);
test("a saved transfer must pay for the added stage, including sparse metadata", () => {
  const base = plan();
  assert.equal(base.data.length, 1);
  const { wholeBytes, splitBytes, indexBytes } = base.cost;
  assert.ok(indexBytes > 0 && splitBytes < wholeBytes);
  const tie = wholeBytes - splitBytes;
  const at = plan({ latencyMs: tie, bytesPerSecond: 1000 });
  assert.equal(at.cost.chosen.reason, "latency");
  const fast = plan({ latencyMs: tie - 1, bytesPerSecond: 1000 });
  assert.equal(fast.cost.chosen.reason, "transfer");
  assert.ok(fast.data.length > 1);
  assert.ok(wholeBytes < 1024 ** 2);
  assert.deepEqual(fast.cost.baseline, base.cost.chosen);
  assert.equal(plan({ latencyMs: tie - 1, bytesPerSecond: 2000 }).data.length, 1);
  assert.equal(plan({ latencyMs: 0 }, 1).cost.chosen.reason, "fileBudget");
});
test("a directory larger than 1 MiB can stay whole; hard storage constraints prevail", () => {
  const long = entries.map(({ min }) => ({
    min: min + "a".repeat(300),
    max: min + "b".repeat(300),
  }));
  const slow = { latencyMs: 100, bytesPerSecond: 100_000_000 };
  const whole = encodeDirectory(long, "v", 25000000, 5000, slow);
  assert.ok(whole.cost.wholeBytes > 1024 ** 2);
  assert.equal(whole.data.length, 1);
  const forced = encodeDirectory(long, "v", 500000, 5000, slow);
  assert.equal(forced.cost.chosen.reason, "maxFile");
  assert.ok(forced.data.every((file) => file.byteLength <= 500000));
});
test("invalid costs fail instead of silently changing layout", () => {
  for (const latencyMs of [-1, NaN, Infinity])
    assert.throws(() => plan({ latencyMs }), /directory/);
  for (const bytesPerSecond of [0, -1, Infinity, NaN])
    assert.throws(() => plan({ bytesPerSecond }), /directory/);
});
