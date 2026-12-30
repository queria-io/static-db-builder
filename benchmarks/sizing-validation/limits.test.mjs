// Characterization tests for the #137 prototype, not requirements for a future writer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { filesFor, planShared } from "../partitioning/sizing.mjs";

const fit = { header: 800, row: 20 };

test("one remaining shared slot can end the search before a feasible allocation", () => {
  const lists = Array(6).fill(50);
  const slots = 3;
  const first = planShared(lists, fit, 256, slots);
  assert.deepEqual(first, { files: 1, dedicated: 6, excess: 1, own: 40 });
  // The writer independently caps overrides. Seven is the planned count, not the file count on disk.
  assert.ok(first.files + first.dedicated > slots);
  const retry = planShared(lists, fit, 256, slots, 2);
  assert.deepEqual(retry, { files: 2, dedicated: 0, excess: 4, own: 160 });
});

test("even the largest threshold cannot accommodate all long lists under a tight cap", () => {
  for (const rows of [100_000, 1_000_000]) {
    const slots = 200;
    const minimum = Math.ceil(rows / 256);
    assert.ok(minimum > slots);
    const result = planShared([rows, ...Array(300).fill(1)], fit, 256, slots, 8);
    assert.equal(result.own, 256);
    assert.equal(result.dedicated, minimum);
  }
});

test("power-of-two rounding can exceed twice the ideal mean read", () => {
  // 110 singleton keys, uniform independent assignment. Each other key collides with probability 1/B.
  const files = filesFor(110, fit, 1);
  assert.equal(files, 2);
  const ratio = (fit.header + fit.row * (1 + 109 / files)) / (fit.header + fit.row);
  assert.ok(ratio > 2 && ratio < 1 + Math.SQRT2);
});

test("nonpositive two-point fits can defeat the termination check", () => {
  // Synthetic byte counts for 64 and 256 rows. Guard each pass through the list
  // instead of letting the prototype loop on NaN or Infinity.
  for (const [small, large] of [[1000, 900], [1000, 4000], [1000, 4100]]) {
    const row = (large - small) / 192;
    const fitted = { header: small - 64 * row, row };
    assert.ok(!Number.isFinite(filesFor(300, fitted, 1)));
    let passes = 0;
    const lists = {
      *[Symbol.iterator]() {
        if (++passes > 8) throw new Error("iteration guard");
        yield* Array(300).fill(1);
      },
    };
    assert.throws(() => planShared(lists, fitted, 256, 200), /iteration guard/);
  }
});
