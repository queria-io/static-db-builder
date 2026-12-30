import assert from "node:assert/strict";
import test from "node:test";
import {
  allCuts, breakEven, bytesAt, expected, fewestFiles, growing, latency, linear, optimal, oracle,
  stopAt, survival, traverse, uniform, worstRatio,
} from "../benchmarks/partitioning/model.mjs";

// A small generator with a fixed seed, so that a failure repeats.
function random(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
const close = (a, b) => assert.ok(Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)), `${a} != ${b}`);
const range = (n) => Array.from({ length: n }, (_, i) => i);
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

// A reader that works like contains(): it stops when it has one match more than the page.
function read(cuts, n, size, matches, k) {
  let bytes = 0, found = 0;
  for (const [i, start] of cuts.entries()) {
    const end = cuts[i + 1] ?? n;
    if (n) bytes += size(start, end);
    found += matches.filter((m) => m >= start && m < end).length;
    if (found > k) break;
  }
  return bytes;
}

test("the block sum equals a reader on empty, short, sparse and clustered lists", () => {
  const size = linear(700, 20);
  const lists = {
    empty: [0, []], one: [1, [0]], short: [5, [1, 4]], none: [300, []],
    sparse: [300, [7, 90, 170, 299]], front: [300, range(30)], end: [300, range(30).map((i) => 270 + i)],
    all: [300, range(300)],
  };
  for (const [name, [n, matches]] of Object.entries(lists))
    for (const k of [1, 3, 20])
      for (const cuts of [[0], uniform(n, 1), uniform(n, 32), growing(n, 8)]) {
        const t = stopAt(matches, k, n);
        const bytes = bytesAt(cuts, n, size, t);
        assert.equal(bytes, read(cuts, n, size, matches, k), name);
        close(expected(cuts, n, size, survival([[t, 1]], n)), bytes);
        if (!n) assert.equal(traverse(cuts, n, size, [t])[0].requests, 0);
      }
});

test("the weighted sum equals the mean over queries", () => {
  const next = random(1);
  const n = 200, size = linear(500, 13);
  const stops = range(50).map(() => [Math.floor(next() * (n + 1)), 1 + next()]);
  const weight = stops.reduce((a, [, w]) => a + w, 0);
  for (const cuts of [[0], uniform(n, 17), growing(n, 5)])
    close(expected(cuts, n, size, survival(stops, n)),
      stops.reduce((a, [t, w]) => a + (w * bytesAt(cuts, n, size, t)) / weight, 0));
});

test("dynamic programming finds the partition that enumeration finds, for any additive size", () => {
  const next = random(2);
  for (let round = 0; round < 60; round++) {
    const n = 1 + Math.floor(next() * 11);
    // Sizes that no formula describes: only the block's ends decide them.
    const table = range(n + 1).map(() => range(n + 1).map(() => 1 + next() * 50));
    const size = (a, b) => table[a][b];
    const S = survival(range(6).map(() => [Math.floor(next() * (n + 1)), next() + 0.01]), n);
    close(optimal(n, size, S).cost, oracle(n, (cuts) => expected(cuts, n, size, S)).cost);
  }
  assert.equal(allCuts(11).length, 1024);
});

test("a reader that fetches ahead breaks the additive cost", () => {
  const n = 10, next = random(5);
  const gaps = range(20).map(() => {
    const size = linear(1 + 3 * next(), 1);
    const stops = range(3).map(() => [Math.floor(next() * (n + 1)), 1]);
    const cost = (cuts) => mean(stops.map(([t]) => traverse(cuts, n, size, [t])[0].bytes));
    return cost(optimal(n, size, survival(stops, n)).cuts) / oracle(n, cost).cost;
  });
  assert.ok(Math.min(...gaps) > 1 - 1e-9 && Math.max(...gaps) > 1.05, gaps.join());
});

test("equal frequency and selectivity can need opposite cuts", () => {
  const n = 1000, k = 20, header = 700, row = 20, size = linear(header, row);
  const plan = (matches) => optimal(n, size, survival([[stopAt(matches, k, n), 1]], n)).cuts;
  const front = range(21), end = range(21).map((i) => n - 21 + i);
  // Both lists have 1000 candidates, 21 matches and two pages.
  assert.equal(plan(front)[1], 21);
  assert.deepEqual(plan(end), [0]);
  assert.ok(bytesAt([0], n, size, stopAt(front, k, n)) > 18 * bytesAt([0, 21], n, size, 20));
});

test("with integral H/r, break-even blocks stay within 1 + H/(H+r) of a reader that knows the answer", () => {
  for (const [header, row] of [[700, 20], [1000, 100], [64, 8], [5000, 1]])
    for (const n of [1, 2, 50, 1000, 20000]) {
      const rows = breakEven(header, row);
      const bound = 1 + header / (header + row);
      assert.ok(worstRatio(uniform(n, rows), n, header, row) <= bound + 1e-9);
      // Any other length: 1 + max(m, 1/m) with m = rb/H.
      for (const b of [1, 7, 64, 512]) {
        const m = (row * b) / header;
        assert.ok(worstRatio(uniform(n, b), n, header, row) <= 1 + Math.max(m, 1 / m) + 1e-9);
      }
    }
});

test("rounding can exceed the continuous bound but stays below two", () => {
  for (const [header, row] of [[7, 3], [1, 4], [3, 2], [1032.286, 27.991]]) {
    const b = breakEven(header, row);
    const bound = Math.max((header + row * b) / (header + row), 1 + header / (row * b));
    assert.ok(bound < 2);
    for (const n of [1, 2, 30, 1000]) {
      const cuts = uniform(n, b);
      assert.ok(worstRatio(cuts, n, header, row) <= bound + 1e-9);
      assert.ok(bytesAt(cuts, n, linear(header, row), n) <= bound * (header + row * n) + 1e-9);
    }
  }
  const ratio = worstRatio(uniform(30, breakEven(7, 3)), 30, 7, 3);
  close(ratio, 160 / 91);
  assert.ok(ratio > 1 + 7 / 10);
});

test("all prefix lengths give the lower bound even when a fixed page limit would not", () => {
  // For K=20 the earliest possible zero-based stop is 20.
  const n = 1000, size = linear(700, 20);
  const cuts = [0, ...uniform(n - 56, 37).map(a => a + 56)];
  const bound = 1 + 700 / 720;
  assert.ok(worstRatio(cuts, n, 700, 20) > bound);
  for (let t = 20; t <= n; t++)
    assert.ok(bytesAt(cuts, n, size, t) < bound * size(0, Math.min(n, t + 1)));
});

test("no partition beats the all-prefix bound uniformly in list length", () => {
  const header = 700, row = 20, bound = 1 + header / (header + row);
  // fewestFiles takes the longest block the ratio allows, so if it fails every partition fails.
  assert.equal(fewestFiles(20000, header, row, bound - 0.01), null);
  assert.deepEqual(fewestFiles(20000, header, row, bound), uniform(20000, 36));
  // On small lists, enumeration agrees with the greedy cuts.
  for (const ratio of [1.2, 1.5, 1.8, 2.2, 3])
    for (const n of [1, 4, 9, 12]) {
      const feasible = allCuts(n).filter((cuts) => worstRatio(cuts, n, 3, 1) <= ratio + 1e-9);
      const greedy = fewestFiles(n, 3, 1, ratio);
      assert.equal(greedy?.length, feasible.length ? Math.min(...feasible.map((c) => c.length)) : undefined);
    }
});

test("allowing a larger ratio needs few files", () => {
  const n = 100000;
  assert.equal(uniform(n, breakEven(700, 20)).length, 2778);
  for (const [ratio, files] of [[2.1, 60], [2.5, 16], [3, 11]]) {
    const cuts = fewestFiles(n, 700, 20, ratio);
    assert.ok(cuts.length <= files, `${ratio}: ${cuts.length}`);
    assert.ok(worstRatio(cuts, n, 700, 20) <= ratio + 1e-9);
  }
  assert.ok(worstRatio(growing(n, 36), n, 700, 20) < 2.55);
});

test("one block length is optimal when the stopping hazard is constant", () => {
  const n = 1200, h = 0.02, header = 700, row = 20;
  const S = range(n).map((a) => (1 - h) ** a);
  const { cuts, cost } = optimal(n, linear(header, row), S);
  const lengths = cuts.slice(1, 12).map((c, i) => c - cuts[i]);
  assert.ok(Math.max(...lengths) - Math.min(...lengths) <= 1, lengths.join());
  // sqrt(2H / rh) is close, and being wrong by 2x costs little.
  const root = Math.sqrt((2 * header) / (row * h));
  assert.ok(Math.abs(lengths[0] - root) / root < 0.35, `${lengths[0]} ${root}`);
  assert.ok(expected(uniform(n, Math.round(root)), n, linear(header, row), S) < 1.03 * cost);
});

test("a file budget couples lists and a price per file can miss the best plan", () => {
  const n = 5, next = random(3);
  let missed = 0;
  for (let round = 0; round < 30; round++) {
    // The least cost of each list with i + 1 files.
    const lists = range(3).map(() => {
      const size = linear(4 * next(), 1);
      const S = survival(range(3).map(() => [Math.floor(next() * (n + 1)), next() + 0.01]), n);
      return range(n).map((i) => Math.min(...allCuts(n).filter((c) => c.length === i + 1)
        .map((c) => expected(c, n, size, S))));
    });
    const plans = range(n ** 3).map((i) => [i % n, Math.floor(i / n) % n, Math.floor(i / n ** 2)])
      .map((plan) => ({ files: plan.reduce((a, b) => a + b, 3), bytes: plan.reduce((a, i, t) => a + lists[t][i], 0) }));
    const best = (budget) => Math.min(...plans.filter((p) => p.files <= budget).map((p) => p.bytes));
    // Exact budgeting is a knapsack: add one list at a time.
    const knapsack = (budget) => Math.min(...lists.reduce((costs, list) =>
      range(budget + 1).map((f) => Math.min(...range(n).map((i) => f > i ? costs[f - i - 1] + list[i] : Infinity))),
      [0, ...Array(budget).fill(Infinity)]));
    // One price per file for all lists only reaches plans on the lower convex hull.
    const hull = range(300).map((i) => i / 50).map((price) =>
      plans.reduce((a, b) => (b.bytes + price * b.files < a.bytes + price * a.files ? b : a)));
    for (const budget of range(10).map((i) => i + 3)) {
      close(knapsack(budget), best(budget));
      const reached = Math.min(...hull.filter((p) => p.files <= budget).map((p) => p.bytes));
      if (best(budget) < reached - 1e-6) missed++;
    }
  }
  assert.ok(missed > 0);
});

test("pages carry on from buffered candidates", () => {
  const size = linear(100, 1);
  const pages = traverse(uniform(100, 10), 100, size, [5, 8, 45, 100]);
  assert.deepEqual(pages.map((p) => p.requests), [1, 1, 8, 10]);
  assert.deepEqual(pages.map((p) => p.waits.length), [1, 0, 3, 2]);
  assert.equal(pages.at(-1).bytes, 1100);
  // Doubling blocks take one request in each round.
  const [all] = traverse(growing(1000, 10), 1000, size, [1000]);
  assert.equal(all.requests, all.rounds);
  // Past the cap, rounds take more blocks.
  const [capped] = traverse(growing(1000, 10, { cap: 40 }), 1000, size, [1000]);
  assert.ok(capped.rounds < capped.requests && capped.rounds <= 8, `${capped.rounds}`);
  assert.equal(latency([[400, 600], [1000]], { rtt: 50, mbps: 8 }), 102);
});
