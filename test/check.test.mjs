import { strict as assert } from "node:assert";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { check, waves } from "static-db-builder/check";

const baseline = { answer: "ok", stages: 2, reads: 20, bytes: 100 };
test("growth includes the limit and rejects either budget independently", () => {
  check([baseline], [{ ...baseline, reads: 21, bytes: 105 }]);
  assert.throws(() => check([baseline], [{ ...baseline, bytes: 106 }]), /bytes/);
  assert.throws(() => check([baseline], [{ ...baseline, reads: 22 }]), /reads/);
  assert.throws(() => check([baseline], [{ ...baseline, bytes: NaN }]), /bytes/);
  assert.throws(() => check([baseline], [baseline], Infinity), /growth/);
});
test("a single regression cannot be offset by a faster query", () => {
  assert.throws(
    () =>
      check(
        [baseline, baseline],
        [
          { ...baseline, stages: 1 },
          { ...baseline, stages: 3 },
        ],
      ),
    /stages 1/,
  );
  assert.throws(() => check([baseline], [{ ...baseline, answer: "wrong" }]), /answer/);
  assert.throws(() => check([baseline], []), /missing/);
});
test("use the same query mix for both totals", () => {
  const trial = [{ ...baseline, reads: 22 }, baseline];
  check([baseline, baseline], trial);
  assert.throws(() => check([{ ...baseline, weight: 4 }, baseline], trial), /reads/);
  assert.throws(() => check([baseline], [{ ...baseline, weight: 0.01 }]), /weight/);
});
test("completion order does not change logical stages", async () => {
  for (const slow of ["exact", "terms"]) {
    const seen = [];
    const result = await waves(
      async (read, once) => {
        await Promise.all([read("exact"), read("terms"), read("terms")]);
        await read("terms");
        await Promise.all([once("a"), once("a")]);
        return "ok";
      },
      async (path, stage) => {
        seen.push(path + stage);
        if (path === slow) await delay(5);
        return [];
      },
    );
    assert.deepEqual(result, { answer: "ok", stages: 2, reads: 4 });
    assert.deepEqual(seen, ["exact1", "terms1", "a2", "a2"]);
  }
});
test("throw on failed load, cache is local to one query", async () => {
  await assert.rejects(
    waves(
      (read) => read("a"),
      async () => {
        throw Error("disk");
      },
    ),
    /disk/,
  );
  assert.deepEqual(
    await waves(
      (read) => read("a"),
      async () => [],
    ),
    { answer: [], stages: 1, reads: 1 },
  );
  assert.deepEqual(
    await waves(
      async () => 1,
      async () => [],
    ),
    { answer: 1, stages: 0, reads: 0 },
  );
});

test("prefix read exceptions are local to the query and require parallel evidence", async () => {
  const { checkPrefix } = await import("../dist/core/check.js");
  const sample = (byStage, bytes) => ({
    answer: "ok",
    byStage,
    bytes,
    reads: byStage.reduce((a, b) => a + b, 0),
    stages: byStage.length,
  });
  const old = sample([1, 1], 500);
  checkPrefix([old], [sample([2, 1], 499)]);
  assert.throws(
    () => checkPrefix([old, old], [sample([2, 1], 500), sample([1], 100)]),
    /without byte saving 0/,
  );
  assert.throws(
    () => checkPrefix([old, old], [sample([1, 1, 1], 200), sample([1], 100)]),
    /stages 0/,
  );
  assert.throws(
    () => checkPrefix([old], [{ ...sample([2, 1], 499), byStage: undefined }]),
    /stage evidence/,
  );
  assert.throws(() => checkPrefix([old], [sample([1, 1], 501)]), /bytes total/);
});
