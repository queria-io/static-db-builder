import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeDirectory } from "../dist/plugins/engine/parquet/planner/directory-build.js";

const entries = Array.from({ length: 2048 }, (_, i) => {
  const key = String(i).padStart(5, "0");
  return { min: key, max: key };
});
const plan = (fileList, slots = 5000) =>
  encodeDirectory(entries, "version", 25 * 1024 ** 2, slots, fileList);
test("the list of files is split when the saved transfer pays for one more round trip", () => {
  const base = plan();
  assert.equal(base.data.length, 1);
  const { wholeBytes, splitBytes, indexBytes } = base.cost;
  assert.ok(indexBytes > 0 && splitBytes < wholeBytes);
  assert.equal(base.cost.chosen.reason, "latency");
  // Entries long enough to save more than the 1,000,000 bytes that a round trip is worth.
  const long = entries.map(({ min }) => ({ min: min + "a".repeat(400), max: min + "b".repeat(400) }));
  const split = encodeDirectory(long, "version", 25 * 1024 ** 2, 5000);
  assert.equal(split.cost.chosen.reason, "transfer");
  assert.ok(split.data.length > 1);
});
test("fileList decides instead of the estimate, and the estimate stays visible", () => {
  const base = plan();
  const paged = plan("paged");
  assert.equal(paged.cost.chosen.reason, "transfer");
  assert.ok(paged.data.length > 1);
  assert.deepEqual(paged.cost.baseline, base.cost.chosen);
  assert.equal(plan("whole").cost.chosen.reason, "whole");
  assert.equal(plan("paged", 1).cost.chosen.reason, "fileBudget");
});
test("a directory larger than 1 MiB can stay whole; hard storage constraints prevail", () => {
  const long = entries.map(({ min }) => ({
    min: min + "a".repeat(300),
    max: min + "b".repeat(300),
  }));
  const whole = encodeDirectory(long, "v", 25000000, 5000, "whole");
  assert.ok(whole.cost.wholeBytes > 1024 ** 2);
  assert.equal(whole.data.length, 1);
  const forced = encodeDirectory(long, "v", 500000, 5000, "whole");
  assert.equal(forced.cost.chosen.reason, "maxFile");
  assert.ok(forced.data.every((file) => file.byteLength <= 500000));
});
