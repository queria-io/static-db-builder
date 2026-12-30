import assert from "node:assert/strict";
import { test } from "node:test";
import { filesFor, planShared } from "../benchmarks/partitioning/sizing.mjs";
import { random } from "../benchmarks/partitioning/queries.mjs";

const fitted = { header: 800, row: 20 };

test("a shared file holds about one header of rows", () => {
  for (const rows of [1, 40, 1000, 12345, 1e6]) {
    const files = filesFor(rows, fitted, 1);
    const each = (rows * fitted.row) / files;
    assert.ok(each <= fitted.header * Math.SQRT2 + 1e-9);
    if (files > 1) assert.ok(each >= fitted.header / Math.SQRT2 - 1e-9);
  }
});

test("reading stays below the bound for any query, and so does storage", () => {
  const next = random(5);
  for (let round = 0; round < 200; round++) {
    const lists = Array.from({ length: 1 + Math.floor(next() * 400) }, () => Math.ceil(1 / next()));
    const { files, own } = planShared(lists, fitted, 256, 1e9);
    const shared = lists.filter((n) => n <= own);
    const rows = shared.reduce((a, b) => a + b, 0);
    // The mean read over the hash of a list, against a file with nothing else in it.
    for (const n of shared) {
      const read = fitted.header + fitted.row * (n + (rows - n) / files);
      assert.ok(read <= (1 + Math.SQRT2) * (fitted.header + fitted.row * n));
    }
    if (rows) assert.ok(files === 1 || files * fitted.header <= Math.SQRT2 * rows * fitted.row + 1e-9);
  }
});

test("the plan fits the files it may use", () => {
  const lists = Array.from({ length: 5000 }, (_, i) => Math.ceil(5000 / (i + 1)));
  for (const slots of [2000, 500, 200]) {
    const { files, dedicated, excess } = planShared(lists, fitted, 256, slots);
    assert.ok(files + dedicated <= slots, slots + " slots");
    assert.ok(excess >= 1);
  }
});
