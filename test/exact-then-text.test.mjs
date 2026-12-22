import assert from "node:assert/strict";
import { test } from "node:test";
import { exactThenText, exact, fullText } from "static-db-builder";

const spec = {
  rows: 1,
  key: (q) => q,
  accept: () => true,
  filterBy: "zone",
  filterValues: () => new Set(),
  maxTerms: 1,
  unfilteredDfLimit: 100,
  tokenize: "bigram",
};
const indexes = { id: exact("label", spec), words: fullText("label", spec) };
const options = { exact: "id", text: "words" };
const resolve = {
  resolveExact: (_, rows) => rows[0]?.label ?? null,
  resolveText: (_, rows, hits, context) => hits[0].row.label + context,
  context: async (q, rows, lookup) => (await lookup("suffix"))[0].label,
};
function fixture() {
  const calls = [];
  const db = {
    bucket: () => 0,
    async get(read, name, key) {
      calls.push([name, key, read]);
      if (name === "id" && key !== "A" && key !== "suffix") return [];
      return [{ label: key, g: key }];
    },
    async getMany(read, name, [g]) {
      calls.push([name, g, read]);
      return [{ g, df: 1, idf: 1 }];
    },
  };
  return { db, calls };
}

test("prefetch only the dictionary, keep unresolved duplicates and input order", async () => {
  for (const prefetch of [true, false, (q) => q === "B"]) {
    const { calls, db } = fixture();
    const run = exactThenText(indexes, { ...options, prefetch });
    assert.deepEqual(await run(db, "cache", ["B", "A", "B"], resolve, "stream"), [
      "Bsuffix",
      "A",
      "Bsuffix",
    ]);
    assert.deepEqual(
      calls.filter(([name]) => name === "words_rare"),
      Array(2).fill(["words_rare", "B", "stream"]),
    );
    assert.equal(calls.filter(([, key]) => key === "suffix").length, 2);
    assert.equal(
      calls.some(([name, key]) => name === "words_terms" && key === "A"),
      prefetch === true,
    );
    assert.deepEqual(await run(db, "cache", [], resolve), []);
  }
});

test("failed speculation cannot break an exact hit, required failures propagate", async () => {
  const { db, calls } = fixture();
  db.getMany = async () => {
    throw Error("dictionary failed");
  };
  const run = exactThenText(indexes, options);
  await assert.deepEqual(await run(db, null, ["A"], resolve), ["A"]);
  const lazy = exactThenText(indexes, { ...options, prefetch: false });
  assert.deepEqual(await lazy(db, null, ["A"], resolve), ["A"]);
  await assert.rejects(lazy(db, null, ["B"], resolve), /dictionary failed/);
  assert.deepEqual(
    calls.map(([, key]) => key),
    ["A", "A", "B", "suffix"],
  );
});

test("reject invalid fallback concurrency at configuration time", () => {
  for (const concurrency of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => exactThenText(indexes, { ...options, overrides: { concurrency } }),
      /invalid search concurrency/,
    );
  }
});

test("bound concurrent fallback work even with out-of-order completion", async () => {
  for (const [settings, expected] of [
    [{}, 1],
    [{ overrides: { concurrency: 2 } }, 2],
    [{ overrides: { concurrency: 9 } }, 3],
  ]) {
    const { db } = fixture();
    let active = 0,
      peak = 0;
    const run = exactThenText(indexes, { ...options, ...settings });
    const answers = await run(db, null, ["B", "A", "C", "D"], {
      ...resolve,
      async context(q) {
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, q === "B" ? 10 : 0));
        active--;
        return "!";
      },
    });
    assert.equal(peak, expected);
    assert.deepEqual(answers, ["B!", "A", "C!", "D!"]);
  }
});

test("start a dictionary read before the exact result is available", async () => {
  const { db, calls } = fixture();
  const { promise, resolve: release } = Promise.withResolvers();
  db.get = () => promise;
  const answer = exactThenText(indexes, options)(db, null, ["A"], resolve);
  assert.equal(calls[0][0], "words_terms");
  release([{ label: "A" }]);
  assert.deepEqual(await answer, ["A"]);
});

test("direct and composed searches score every selected term once and filter by default", async () => {
  const row = { id: "X", label: "ABC", zone: "west", variant: "one" };
  const alias = { ...row, variant: "two" };
  const other = { ...row, id: "Y", zone: "east" };
  const db = {
    async getMany() {
      return [
        { g: "BC", df: 2, idf: 1.25 },
        { g: "AB", df: 1, idf: 2 },
      ];
    },
    async get(_, name, g) {
      if (name === "id") return [row];
      return (g === "AB" ? [row, row, alias, other] : [row]).map((r) => ({ ...r, g }));
    },
  };
  const words = fullText("label", {
    ...spec,
    document: "id",
    filterValues: () => new Set(["west"]),
    maxTerms: 2,
    unfilteredDfLimit: 1,
  });
  const hit = (row, score, ...matchedTerms) => ({ row, score, matchedTerms });
  const search = words.bind(db, "words", null);
  const expected = [hit(row, 3.25, "AB", "BC"), hit(alias, 2, "AB")];
  const run = exactThenText({ ...indexes, words }, options);
  const resolve = { resolveExact: () => null, resolveText: (_q, _rows, result) => result };
  assert.deepEqual(await search("ABC"), expected);
  assert.deepEqual(await run(db, null, ["ABC"], resolve), [expected]);
  const both = await search("ABC", { includeUnfiltered: true });
  assert.deepEqual(both, {
    filtered: expected,
    unfiltered: [hit(row, 2, "AB"), hit(alias, 2, "AB"), hit(other, 2, "AB")],
    queryScore: 3.25,
  });
  assert.deepEqual(await run(db, null, ["ABC"], { ...resolve, includeUnfiltered: true }), [both]);
});

test("a recognized term without a posting is distinct from an unknown term", async () => {
  const words = fullText("label", { ...spec, document: "id", unfilteredDfLimit: 1 });
  const db = {
    async getMany(_, name, [g]) {
      return g === "AB" ? [{ g, df: 2, idf: 0 }] : [];
    },
    async get(_, name) {
      assert.equal(name, "id");
      return [{ id: "x", label: "AB" }];
    },
  };
  const run = exactThenText({ ...indexes, words }, options);
  const [known, unknown] = await run(db, null, ["AB", "CD"], {
    includeUnfiltered: true,
    resolveExact: () => null,
    resolveText: (_q, _rows, r) => r,
  });
  assert.deepEqual(known, { queryScore: 0, unfiltered: [], filtered: [] });
  assert.deepEqual(unknown, { queryScore: null, unfiltered: [], filtered: [] });
});

test("mixed batch prepares in parallel and consumes only the required result", async () => {
  const { db } = fixture();
  const calls = [];
  const words = {
    operations: () => ({
      async prepare(q) {
        calls.push("prepare " + q);
        if (q === "A") throw Error("unused");
        return {
          execute: async () => {
            calls.push("execute " + q);
            return [{ row: { label: q } }];
          },
        };
      },
    }),
  };
  const run = exactThenText({ id: indexes.id, words }, options);
  assert.deepEqual(await run(db, null, ["A", "B"], resolve), ["A", "Bsuffix"]);
  assert.deepEqual(calls, ["prepare A", "prepare B", "execute B"]);
  db.getMany = async () => {
    throw Error("needed");
  };
  await assert.rejects(exactThenText(indexes, options)(db, null, ["B"], resolve), /needed/);
});
