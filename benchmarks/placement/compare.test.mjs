import assert from "node:assert/strict";
import test from "node:test";
import { recommend } from "./compare.mjs";

test("first-page savings must survive every cumulative page and the budget", () => {
  const run = (setting, first, full, files = 10) => ({
    setting, files, indexBytes: 2000, sha256: "fixture",
    results: [{ term: "ab", limit: 1, matches: 2, pages: [
      { bytes: first, reads: 1, rounds: 1 }, { bytes: full, reads: 2, rounds: 2 },
    ] }],
  });
  const base = run("auto", 100, 200);
  const choices = [run("too many files", 10, 200, 5001), run("regression", 20, 221)];
  assert.equal(recommend(choices, base, 1.1).setting, "auto");
  choices.push(run("safe", 90, 220));
  assert.equal(recommend(choices, base, 1.1).setting, "safe");
  assert.equal(recommend(choices, base, 1).setting, "auto");
});
