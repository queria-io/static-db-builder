import assert from "node:assert/strict";
import test from "node:test";
import { windowCuts } from "./windows.mjs";

function* partitions(n, m, prefix = []) {
  if (m === 1) yield [...prefix, n];
  else for (let end = (prefix.at(-1) ?? 0) + 1; end <= n - m + 1; end++)
    yield* partitions(n, m - 1, [...prefix, end]);
}

// Replay each possible stop without using the solver's endpoint bound.
function worst(cuts, h) {
  let ratio = 1;
  for (let t = 2; t <= cuts.at(-1); t++) {
    let j = 0;
    for (let w = 1; j === 0 || cuts[j - 1] < t; w = Math.min(32, w * 2))
      j = Math.min(cuts.length, j + w);
    ratio = Math.max(ratio, (j * h + cuts[j - 1]) / (h + t));
  }
  return ratio;
}

test("first-page windows match exhaustive search for each file count", () => {
  assert.deepEqual(windowCuts(0, 0, 1), []);
  assert.deepEqual(windowCuts(1, 1, 1), [1]);
  assert.throws(() => windowCuts(2, 3, 1));
  for (let n = 2; n <= 14; n++) for (let m = 1; m <= n; m++) {
    for (const h of [0, 0.5, 2, 16]) {
      let best = Infinity;
      for (const cuts of partitions(n, m)) best = Math.min(best, worst(cuts, h));
      const actual = windowCuts(n, m, h);
      assert.equal(actual.length, m);
      assert.equal(actual.at(-1), n);
      assert.ok(actual.every((v, i) => v > (actual[i - 1] ?? 0)));
      assert.ok(Math.abs(worst(actual, h) - best) < 1e-8);
    }
  }
});

test("a long list reaches the 32-file cap and a partial last window", () => {
  const fixed = Array.from({ length: 157 }, (_, i) => Math.min(10000, 64 * (i + 1)));
  const cuts = windowCuts(10000, fixed.length, 30);
  assert.equal(cuts.length, fixed.length);
  assert.equal(cuts.at(-1), 10000);
  assert.ok(worst(cuts, 30) <= worst(fixed, 30) + 1e-8);
});
