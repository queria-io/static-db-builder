import assert from "node:assert/strict";
import test from "node:test";
import { allocate, enumerate, partition, reach } from "./oracle.mjs";

const samples = (...rows) => rows.map(row => Array.from(row, bit => bit === "1"));

// Independent sequential reader. Fetch whole files, then verify each row.
function read(row, k, ends, bytes) {
  let total = 0;
  let matches = 0;
  let start = 0;
  for (const end of ends) {
    total += bytes(start, end);
    for (; start < end; start++) {
      if (row[start] && ++matches > k) return total;
    }
  }
  return total;
}

test("cold reads include lookahead, even across a file boundary", () => {
  const bytes = (a, b) => 5 + (b - a) * 2;
  for (const rows of [samples(""), samples("1"), samples("11110000", "00001111",
    "00000000", "10000001", "10101010", "00111100", "11000000", "01100100")]) {
    const n = rows[0].length;
    for (const k of [1, 2, 3, n + 1]) {
      const p = reach(rows, k);
      for (let size = 1; size <= n + 1; size++) {
        const ends = Array.from({ length: Math.ceil(n / size) },
          (_, i) => Math.min(n, (i + 1) * size));
        const predicted = ends.reduce((sum, b, i) => sum + p[i * size] * bytes(i * size, b), 0);
        const actual = rows.reduce((sum, row) => sum + read(row, k, ends, bytes), 0);
        assert.equal(predicted, actual / rows.length);
      }
    }
  }
});

test("equal selectivity and frequency can favor different cuts", () => {
  function solve(row) {
    const p = reach(samples(row), 2);
    return allocate([partition(8, (a, b) => p[a] * (2 + b - a))], 2);
  }
  assert.deepEqual(solve("11110000"), { cost: 5, ends: [[3, 8]] });
  assert.deepEqual(solve("00001111"), { cost: 9, ends: [[7, 8]] });
});

test("dynamic programming agrees with all legal cuts for each file count", () => {
  for (let n = 0; n <= 10; n++) {
    const cost = (a, b) => b - a > 4 ? Infinity : (n - a) * (3 + (b - a) ** 2);
    const expected = enumerate(n, cost);
    const actual = partition(n, cost);
    assert.deepEqual(actual.map(x => x.cost), expected.map(x => x.cost));
    actual.forEach(({ ends, cost: total }, count) => {
      assert.equal(ends.length, count);
      assert.equal(ends.at(-1) ?? 0, n);
      assert.equal(ends.reduce((sum, b, i) => sum + cost(ends[i - 1] ?? 0, b), 0), total);
    });
  }
});

test("one spare file goes to the list with greater weighted savings", () => {
  const p = reach(samples("1111"), 1);
  const tables = [1, 3].map(weight => partition(4, (a, b) => weight * p[a] * (1 + b - a)));
  assert.equal(allocate(tables, 1), undefined);
  assert.deepEqual(allocate(tables, 3), { cost: 14, ends: [[4], [2, 4]] });
  assert.deepEqual(allocate(tables, 8), { cost: 12, ends: [[2, 4], [2, 4]] });
});
