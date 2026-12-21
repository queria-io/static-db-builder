import test from "node:test";
import assert from "node:assert/strict";
import { assess, benchmark } from "../dist/benchmark.js";

test("benchmark grades contracts, not the order of expected IDs", () => {
  const query = { q: "maps", limit: 2, where: { kind: "post" }, expected: ["a", "b"] };
  const hit = (id, kind = "post") => ({ row: { id, kind } });
  const check = (...hits) => assess(query, hits, "id");
  assert.deepEqual(check(hit("b"), hit("a")), { errors: [], ids: ["b", "a"] });
  assert.deepEqual(check(hit("a"), hit("b", "news")).errors, ["where"]);
  assert.deepEqual(check(hit("a"), hit("a"), hit("b")).errors, [
    "duplicate id",
    "limit",
    "expected set",
  ]);
  assert.deepEqual(check().errors, ["expected set"]);
  assert.ok(check(hit(undefined)).errors.includes("missing string id"));
});

test("benchmark rejects an empty workload or a single candidate before building", async () => {
  const config = {
    id: "id",
    index: "docs",
    candidates: { one: "one.ts" },
    inputs: [{ q: "q", limit: 2 }],
  };
  await assert.rejects(benchmark({}, config), /at least two/);
  await assert.rejects(
    benchmark({}, { ...config, candidates: { ...config.candidates, two: "two.ts" }, inputs: [] }),
    /inputs/,
  );
});
