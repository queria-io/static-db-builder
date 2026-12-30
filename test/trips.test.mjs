import assert from "node:assert/strict";
import { test } from "node:test";
import { blockRows } from "../benchmarks/partitioning/sizing.mjs";
import { keepFiles } from "../benchmarks/partitioning/capped.mjs";

test("blocks are as far from the best size for bytes as from the best size for time", () => {
  for (const header of [800, 1500, 4400]) for (const row of [9, 25, 90]) {
    const bytes = blockRows({ header, row }, 100_000) * row;
    const [above, below] = [bytes / header, 100_000 / bytes];
    assert.ok(Math.max(above / below, below / above) <= 2 + 1e-9);
  }
});

test("a limit keeps the files with the most keys and counts the keys it drops", () => {
  const parts = new Map([[4, ["ab"]], [7, ["bc", "cd"]], [1, ["de"]], [9, ["ef", "fg", "gh"]]]);
  const { kept, dropped } = keepFiles(parts, 3);
  assert.deepEqual([...kept.keys()], [9, 7, 1]);
  assert.equal(dropped, 1);
});
