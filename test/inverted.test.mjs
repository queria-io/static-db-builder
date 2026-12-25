import assert from "node:assert/strict";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { table, text } from "static-db-builder";
import { contains, inverted } from "static-db-builder/engine/parquet/client";
import { prepareTerms } from "../dist/plugins/engine/parquet/inverted-build.js";
import { termsOf } from "../dist/plugins/engine/parquet/terms.js";

const items = table({ id: text(), label: text(), zone: text() });
/** An index over postings held in memory. */
function fixture(index, postings, split = () => false) {
  const calls = [];
  const db = {
    split,
    async getMany(read, name, keys) {
      calls.push([read, name, ...keys]);
      return keys
        .filter((g) => postings[g])
        .map((g) => ({ g, df: BigInt(postings[g].length), idf: 1 / postings[g].length }));
    },
    async get(read, name, g, values) {
      calls.push([read, name, g, values && [...values]]);
      return (postings[g] ?? []).map((row) => ({ g, ...row }));
    },
  };
  return { calls, search: index.bind(db, "words", "cache", "stream") };
}
const row = (id, label, zone = "west") => ({ id, label, zone });

test("matches() returns each row once with its terms and checks the filter value", async () => {
  const [a, b, c] = [row("a", "ABC"), row("b", "AB"), row("c", "AB", "east")];
  const { calls, search } = fixture(
    inverted(items.label, { document: items.id, filterBy: items.zone }),
    { AB: [a, a, b, c], BC: [a] },
  );
  const found = await search.terms("ABCD");
  assert.deepEqual(found, [
    { text: "AB", df: 4, idf: 0.25 },
    { text: "BC", df: 1, idf: 1 },
  ]);
  const [ab, bc] = found;
  assert.deepEqual(await search.matches([bc, ab, { ...ab }], { where: { zone: ["west"] } }), [
    { row: a, terms: [bc, ab] },
    { row: b, terms: [ab] },
  ]);
  assert.equal((await search.matches(found)).length, 3);
  assert.deepEqual(calls.slice(0, 3), [
    ["cache", "words_terms", "AB", "BC", "CD"],
    ["stream", "words_rare", "BC", ["west"]],
    ["stream", "words_rare", "AB", ["west"]],
  ]);
  // Values that the caller adds to a term come back with it.
  const [hit] = await search.matches([{ text: "BC", weight: 3 }]);
  assert.equal(hit.terms[0].weight, 3);
});

test("readAhead reads the rows with the dictionary, and the search reads nothing more", async () => {
  const [a, b, c] = [row("a", "ABC"), row("b", "AB"), row("c", "AB", "east")];
  const postings = { AB: [a, b, c], BC: [a] };
  // AB is split by zone, so its rows are read ahead only for the zone the search will use.
  const split = (name, g) => name === "words_rare" && g === "AB";
  const open = (access) =>
    fixture(inverted(items.label, { document: items.id, filterBy: items.zone, access }), postings, split);
  const ahead = open({ termsPerQuery: 3, readAhead: true });
  const where = { where: { zone: ["west"] } };
  const found = await ahead.search.terms("ABCD", where);
  assert.deepEqual(ahead.calls, [
    ["stream", "words_rare", "AB", ["west"]],
    ["stream", "words_rare", "BC", undefined],
    ["stream", "words_rare", "CD", undefined],
    ["cache", "words_terms", "AB", "BC", "CD"],
  ]);
  assert.deepEqual(await ahead.search.matches(found, where), [
    { row: a, terms: found },
    { row: b, terms: [found[0]] },
  ]);
  assert.equal(ahead.calls.length, 4);
  // Without the filter, the split term waits for the search.
  const unfiltered = open({ termsPerQuery: 3, readAhead: true });
  await unfiltered.search.terms("ABCD");
  assert.equal(unfiltered.calls.length, 3);
  // A text with more terms than a search uses reads nothing ahead.
  const long = open({ termsPerQuery: 2, readAhead: true });
  await long.search.terms("ABCD");
  assert.deepEqual(long.calls, [["cache", "words_terms", "AB", "BC", "CD"]]);
  // The answers are those of a client that does not read ahead.
  const plain = open({ termsPerQuery: 3 });
  assert.deepEqual(
    await plain.search.matches(await plain.search.terms("ABCD"), where),
    await ahead.search.matches(found, where),
  );
});

test("contains() reads only the rarest term, keeps equal rows and verifies the whole text", async () => {
  const [a, b] = [row("a", "xABCx"), row("b", "BC AB")];
  const { calls, search } = fixture(contains(items.label), { AB: [a, a, b], BC: [a, a, b, b] });
  assert.deepEqual(await search("ABC"), [a, a]);
  assert.deepEqual(calls, [
    ["cache", "words_terms", "AB", "BC"],
    ["stream", "words_rare", "AB", undefined],
  ]);
  // No row has CD, so no posting is read.
  assert.deepEqual(await search("ABCD"), []);
  assert.equal(calls.length, 3);
  await search.preload("ABC");
  assert.equal(calls.length, 4);
  await assert.rejects(search("A"), /contains requires at least 2 characters/);
  const trigram = fixture(contains(items.label, { tokenize: "trigram" }), {}).search;
  await assert.rejects(trigram("AB"), /contains requires at least 3 characters/);
});

test("invalid settings fail when the index is declared", () => {
  assert.throws(() => inverted(items.label, { tokenize: "word" }), /unknown tokenize word/);
  assert.throws(
    () => inverted(items.label, { access: { unfilteredDf: 5 } }),
    /unfilteredDf requires filterBy/,
  );
  for (const termsPerQuery of [0, 1.5, NaN])
    assert.throws(
      () => inverted(items.label, { access: { termsPerQuery } }),
      /access.termsPerQuery must be a positive integer/,
    );
  assert.throws(() => inverted(table({ G: text() }).G), /Column "g" is reserved/);
});

test("the build and the client cut text into the same terms", async (t) => {
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  t.after(() => {
    db.closeSync();
    instance.closeSync();
  });
  const labels = [
    "",
    "a",
    "ab",
    "abc",
    "aaaa",
    "abcabc",
    "𠮷野家",
    "𠮷",
    "東京都",
    "e\u0301a",
    "a b",
  ];
  await db.run("create temp table labels (label varchar)");
  await db.run(`insert into labels values ${labels.map((v) => `('${v}')`).join(", ")}, (null)`);
  for (const size of [2, 3]) {
    const options = { key: "label", projection: ["label"], size };
    await prepareTerms(db, "labels", options, { dictionary: "d", postings: "p" });
    const rows = (await db.runAndReadAll("select label, g from p")).getRowObjects();
    for (const label of labels)
      assert.deepEqual(
        rows
          .filter((r) => r.label === label)
          .map((r) => r.g)
          .sort(),
        termsOf(label, size).sort(),
        `${label} ${size}`,
      );
    assert.ok(rows.every((r) => r.label !== null));
  }
});
