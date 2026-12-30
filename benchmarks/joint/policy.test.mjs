import test from "node:test";
import assert from "node:assert/strict";
import { lookup, refine, run, split } from "./reader.mjs";
import { cost, choose } from "./guard.mjs";

test("charge every round on both links, with integer concurrency", () => {
  const trace = { bytes: 19, gets: 8, rounds: [1, 7] };
  assert.equal(cost(trace, 6), 302419);
  assert.equal(cost(trace, 32), 202419);
  assert.throws(() => cost(trace, Infinity));
});

test("guard enforces every safety constraint and a strict H1 gain", () => {
  const mix = { bytes: 100, h1: 1000, h2: 500 };
  const base = { files: 10, indexBytes: 8, calibration: { typing: mix, lookup: mix } };
  const candidate = { ...base, calibration: { ...base.calibration, typing: { ...mix, h1: 999 } } };
  assert.ok(choose(base, candidate, 10));
  assert.ok(!choose(base, base, 10));
  assert.ok(!choose(base, candidate, 9));
  assert.ok(!choose(base, { ...candidate, indexBytes: 21 }, 10));
  for (const key of Object.keys(mix)) {
    const lookup = { ...mix, [key]: mix[key] + 1 };
    assert.ok(!choose(base, { ...candidate, calibration: { ...candidate.calibration, lookup } }, 10));
  }
});

test("doubling waves and independent overlapping queries", async () => {
  assert.equal(refine(32, 32, 1), false);
  assert.equal(refine(33, 32, 6), true);
  assert.equal(refine(96, 32, 7), false);
  assert.equal(refine(97, 32, 7), true);
  const keys = Array.from({ length: 9 }, (_, i) => i);
  async function search(cap, adaptive, df, missing) {
    const policy = { cap, adaptive, partial: 0, extra: 0 };
    const result = await run(policy, () => lookup(async (wanted, pending) => {
      const groups = new Map(wanted.map(i => [i, [i]]));
      await Promise.resolve();
      split(groups, pending);
      return [...groups.keys()].filter(i => i !== missing).map(i => ({ df: i === 8 ? 1 : df }));
    }, keys, 32));
    return [result.length, policy.extra];
  }
  assert.deepEqual(await Promise.all([
    search(true, true, 65), search(true, false, 65), search(true, true, 32),
    search(false, false, 65), search(true, true, 65, 0), search(true, true, 65, 8),
  ]), [[9, 1], [6, 0], [6, 0], [9, 0], [0, 0], [0, 1]]);
});
