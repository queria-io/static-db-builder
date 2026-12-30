import assert from "node:assert/strict";
import test from "node:test";
import { allocate } from "./allocate.mjs";

const modes = ["uniform", "weighted", "df"];

function items(groups) {
  return groups.flatMap((group, bucket) =>
    group.map((df, i) => ({ term: bucket + "-" + i, df, bucket })));
}

// Independent oracle: sum the whole files read for each key, including
// headers. For the df baseline minimize total df left in shared files.
function cost(keys, selected, mode) {
  const left = new Map();
  for (const key of keys) {
    if (!selected.has(key.term))
      left.set(key.bucket, (left.get(key.bucket) ?? 0) + key.df);
  }
  let total = 0;
  for (const key of keys) {
    if (!left.has(key.bucket)) return Infinity;
    const own = selected.has(key.term);
    if (mode === "df") total += own ? 0 : key.df;
    else {
      const rows = own ? key.df : left.get(key.bucket);
      total += (11 + 3 * rows) * (mode === "uniform" ? 1 : key.df);
    }
  }
  return total;
}

function check(keys) {
  const max = keys.length - new Set(keys.map(k => k.bucket)).size;
  for (const mode of modes) {
    const best = Array(max + 1).fill(Infinity);
    for (let mask = 0; mask < 2 ** keys.length; mask++) {
      const chosen = new Set(keys.filter((_, i) => mask & (1 << i)).map(k => k.term));
      if (chosen.size <= max)
        best[chosen.size] = Math.min(best[chosen.size], cost(keys, chosen, mode));
    }
    const all = allocate(keys, keys.length, mode);
    assert.equal(all.length, max);
    assert.deepEqual(allocate(keys.toReversed(), keys.length, mode), all);
    for (let k = 0; k <= max; k++) {
      const selected = allocate(keys, k, mode);
      assert.deepEqual(selected, all.slice(0, k));
      assert.equal(new Set(selected).size, k);
      assert.equal(cost(keys, new Set(selected), mode), best[k], mode + " at " + k);
    }
  }
}

test("every budget matches exhaustive extraction on small buckets", () => {
  check([]);
  check(items([[3], [1]]));
  check(items([[1, 2, 3, 4, 5, 6, 7]]));
  check(items([[2, 1], [1], [5, 2, 6], [7, 1, 4]]));
  // Every assignment of three frequencies to five keys in two buckets.
  for (let code = 0; code < 3 ** 5; code++) {
    const f = Array.from({ length: 5 }, (_, i) => [1, 3, 8][Math.floor(code / 3 ** i) % 3]);
    check(items([f.slice(0, 3), f.slice(3)]));
  }
});

test("the largest df need not give the largest gain", () => {
  const keys = items([[10, 1], [4, 3, 2, 1], [6, 6]]);
  assert.deepEqual(allocate(keys, 1, "df"), ["0-0"]);
  assert.deepEqual(allocate(keys, 1, "uniform"), ["1-0"]);
  assert.deepEqual(allocate(keys, 1, "weighted"), ["2-0"]);
});

test("equal gains are deterministic and large products are exact", () => {
  const same = items([[4, 4, 4], [4, 4, 4]]);
  for (const mode of modes)
    assert.deepEqual(allocate(same, 9, mode), ["0-0", "1-0", "0-1", "1-1"]);
  const d = 2n ** 40n;
  assert.deepEqual(allocate(items([[d + 1n, d - 1n], [d, d]]), 1, "weighted"), ["1-0"]);
  assert.throws(() => allocate([], -1, "df"), /limit/);
  assert.throws(() => allocate([], 1, "missing"), /rule/);
  assert.throws(() => allocate(items([[0, 1]]), 1, "df"), /frequency/);
});
