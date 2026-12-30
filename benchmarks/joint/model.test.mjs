import assert from "node:assert/strict";
import test from "node:test";
import { chooseDictionary, dictionaryCost } from "./model.mjs";

// Assign every dictionary row explicitly. A query of length k asks for
// the first k rows by symmetry. Charge actual file sizes on each assignment.
function enumerate({ rows, header, row }, buckets) {
  let total = 0;
  for (let code = 0; code < buckets ** rows; code++) {
    const files = Array.from({ length: rows }, (_, i) => Math.floor(code / buckets ** i) % buckets);
    const keys = new Set();
    for (const file of files.slice(0, 8)) {
      keys.add(file);
      const count = files.filter(x => keys.has(x)).length;
      total += count * row + keys.size * (header + 300) + (keys.size > 6 ? 200000 : 100000);
    }
  }
  return total / buckets ** rows / Math.min(8, rows);
}

test("dictionary expectation matches explicit hashing, including requested rows", () => {
  for (let rows = 1; rows <= 6; rows++) {
    const data = { rows, header: 900, row: 3000 };
    for (const buckets of [1, 2, 3, 4]) {
      const expected = enumerate(data, buckets);
      assert.ok(Math.abs(dictionaryCost(data, buckets) - expected) < 1e-8);
    }
    for (const slots of [1, 2, 3, 4, 7]) {
      const allowed = [1, 2, 4].filter(n => n <= slots);
      const expected = allowed.sort((a, b) => enumerate(data, a) - enumerate(data, b))[0];
      assert.equal(chooseDictionary({ ...data, slots }), expected);
    }
  }
});

test("the seventh distinct file costs another trip even when the mean is below six", () => {
  const data = { rows: 7, header: 500, row: 10 };
  let oneTrip = 100000;
  for (let k = 1; k <= 7; k++) {
    const files = 8 * (1 - (7 / 8) ** k);
    oneTrip += (800 * files + 10 * (k + (7 - k) * files / 8)) / 7;
  }
  const secondTrip = 100000 * (8 * 7 * 6 * 5 * 4 * 3 * 2) / 8 ** 7 / 7;
  assert.ok(Math.abs(dictionaryCost(data, 8) - oneTrip - secondTrip) < 1e-8);
});

test("valid budgets, small dictionaries and invalid fits", () => {
  const data = { rows: 1000, header: 800, row: 1, slots: 95 };
  assert.equal(chooseDictionary(data), 1);
  assert.equal(chooseDictionary({ ...data, row: 1e6 }), 64);
  assert.equal(chooseDictionary({ ...data, rows: 0 }), 1);
  assert.equal(chooseDictionary({ ...data, rows: 1 }), 1);
  for (const invalid of [{ slots: 0 }, { row: NaN }, { header: 0 }, { rows: -1 }])
    assert.throws(() => chooseDictionary({ ...data, ...invalid }), RangeError);
});
