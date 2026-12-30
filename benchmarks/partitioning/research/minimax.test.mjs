import assert from "node:assert/strict";
import test from "node:test";
import { plan } from "./minimax.mjs";

function* partitions(n, m, prefix = []) {
  if (m === 1) yield [...prefix, n];
  else for (let end = (prefix.at(-1) ?? 0) + 1; end <= n - m + 1; end++)
    yield* partitions(n, m - 1, [...prefix, end]);
}

function cost(cuts, t, h, speculative = false) {
  let count = cuts.findIndex(b => b >= t) + 1;
  if (speculative) {
    let windowEnd = 0;
    for (let w = 1; windowEnd < count; w = Math.min(32, w * 2)) windowEnd += w;
    count = Math.min(cuts.length, windowEnd);
  }
  return count * h + cuts[count - 1];
}

function worst(cuts, h, baseline, guards, speculative = false) {
  let ratio = 1;
  for (let t = 2; t <= cuts.at(-1); t++) {
    for (const { overhead, factor } of guards)
      if (cost(cuts, t, overhead) > factor * cost(baseline, t, overhead)) return Infinity;
    ratio = Math.max(ratio, cost(cuts, t, h, speculative) / (h + t));
  }
  return ratio;
}

test("check all cuts and all stops against greedy, including pointwise guards", () => {
  assert.deepEqual(plan(0, 4, 2), []);
  let trials = 0, worse = 0, earlier = 0;
  for (let n = 2; n <= 14; n++) for (let b = 1; b <= n; b++) {
    const m = Math.ceil(n / b);
    const fixed = Array.from({ length: m }, (_, i) => Math.min(n, b * (i + 1)));
    for (const h of [0, 0.5, 2, 16]) {
      let optimalWindow = Infinity;
      for (const other of partitions(n, m))
        optimalWindow = Math.min(optimalWindow, worst(other, h, fixed, [], true));
      const windows = plan(n, b, h, [], true);
      assert.ok(Math.abs(optimalWindow - worst(windows, h, fixed, [], true)) < 1e-8);
      const limits = [h, h + 100].map(overhead => ({ overhead, factor: 1.1 }));
      for (const guards of [[], limits]) {
        const cuts = plan(n, b, h, guards);
        assert.equal(cuts.length, m);
        assert.equal(cuts.at(-1), n);
        assert.ok(cuts.every((v, i) => v > (cuts[i - 1] ?? 0)));
        let best = Infinity;
        for (const other of partitions(n, m))
          best = Math.min(best, worst(other, h, fixed, guards));
        assert.ok(Math.abs(best - worst(cuts, h, fixed, guards)) < 1e-8);
        trials++;
        if (guards.length && cuts[0] < fixed[0]) earlier++;
        if (!guards.length && worst(cuts, h, fixed, [], true) > best + 1e-8) worse++;
      }
    }
  }
  console.log({ trials, worse, earlier });
  assert.ok(worse > 0);
  assert.equal(earlier, 0);
});

test("full windows double up to 32 and preserve the file budget", () => {
  const cuts = plan(10000, 64, 30, [], true);
  assert.equal(cuts.length, 157);
  assert.equal(cuts.at(-1), 10000);
  assert.ok(cuts.every((v, i) => v > (cuts[i - 1] ?? 0)));
  const fixed = cuts.map((_, i) => Math.min(10000, 64 * (i + 1)));
  assert.ok(worst(cuts, 30, fixed, [], true) <= worst(fixed, 30, fixed, [], true) + 1e-8);
});
