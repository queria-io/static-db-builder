const target = { host: objectStorage(), pin: { version: "v1" }, path: "data", manifest: "index.json" };
import { objectStorage } from "static-db-builder/host/object-storage";
import assert from "node:assert/strict";
import { test } from "node:test";
import { hash } from "static-db-builder/engine/parquet/internals";
import { open } from "static-db-builder/engine/parquet/internals";
import { waves } from "static-db-builder/check";

const tables = {
  names: { kind: "hash", path: "data/names", key: "name", buckets: 17, hash: "bucket[17]" },
  words: { kind: "hash", path: "data/words", key: "word", buckets: 8, hash: "bucket[8]" },
  hot: {
    kind: "filtered",
    path: "data/hot",
    group: "group_id",
    column: "city",
    buckets: 4,
    hash: "bucket[4]",
  },
  metadata: { kind: "plain", path: "data/metadata" },
};
const manifest = { sdb: 1, version: "v1", tables };

test("reject incompatible versions, algorithms, paths and partition counts before reading", () => {
  assert.throws(() => open(manifest, { ...target, pin: { version: "v2" } }));
  assert.throws(() => open({ ...manifest, sdb: 2 }, target));
  for (const [name, patch] of [
    ["names", { hash: "unknown" }],
    ["names", { hash: "poly131" }],
    ["names", { hash: "bucket[16]" }],
    ["hot", { hash: "poly131" }],
    ["hot", { hash: "bucket[3]" }],
    ["names", { path: "data/words" }],
    ["words", { buckets: 0 }],
    ["hot", { buckets: -1 }],
    ["names", { buckets: 1.5 }],
    ["words", { buckets: NaN }],
  ]) {
    const changed = { ...tables, [name]: { ...tables[name], ...patch } };
    assert.throws(() => open({ ...manifest, tables: changed }, target), JSON.stringify(patch));
  }
});

test("get hashes UTF-8 bytes and keeps all exact matches in file order", async () => {
  const index = open(manifest, target);
  const name = "𠮷野家";
  const rows = [
    { name, id: 1 },
    { name: "other", id: 2 },
    { name, id: 3 },
  ];
  const matches = await index.get(
    async (path) => {
      assert.equal(path, "data/names/15.parquet");
      return rows;
    },
    "names",
    name,
  );
  assert.deepEqual(matches, [rows[0], rows[2]]);
  await assert.rejects(async () => index.get(async () => [{ id: 1 }], "names", name));
});

test("getMany loads a shared bucket once even with no cache and excludes unrelated rows", async () => {
  const index = open(manifest, target);
  const paths = [];
  const read = async (path) => {
    paths.push(path);
    return [{ word: "D" }, { word: "F" }, { word: "A" }];
  };
  const rows = await index.getMany(read, "words", ["A", "D", "A"]);
  assert.deepEqual(rows.map((row) => row.word).sort(), ["A", "D"]);
  assert.deepEqual(await index.getMany(read, "words", [], false), []);
  assert.deepEqual(paths, ["data/words/6.parquet"]);
});

test("overlap independent lookups to save one round trip without changing file count", async () => {
  const index = open(manifest, target);
  const files = {
    "data/names/9.parquet": [],
    "data/words/6.parquet": [{ word: "A" }],
  };
  for (const parallel of [true, false]) {
    const result = await waves(
      async (read) => {
        const exact = index.get(read, "names", "A");
        const dictionary = () => index.getMany(read, "words", ["A"]);
        return parallel ? Promise.all([exact, dictionary()]) : [await exact, await dictionary()];
      },
      async (path) => files[path],
    );
    assert.deepEqual(result, { answer: [[], [{ word: "A" }]], stages: parallel ? 1 : 2, reads: 2 });
  }
});

test("filterValue returns a complete bucket, leaving exact city filters to the caller", async () => {
  const index = open(manifest, target);
  const rows = [{ city: "001" }, { city: "006" }];
  assert.equal(index.bucket("hot", "001"), 0);
  assert.equal(index.bucket("hot", "006"), 0);
  const found = await index.filterValue(
    async (path) => {
      assert.equal(path, "data/hot/7/0.parquet");
      return rows;
    },
    "hot",
    7,
    "006",
  );
  assert.deepEqual(found, rows);
  for (const code of ["", " ", null]) {
    assert.throws(() => index.bucket("hot", code));
  }
});

test("Iceberg string buckets use UTF-8, seed 0 and sign-bit masking", () => {
  // Iceberg Appendix B and independent mmh3 x86_32 vectors.
  for (const [key, signed] of [
    ["", 0], ["iceberg", 1210000089], ["A", 1423767502], ["é", 269551495],
    ["éa", 1417081424], ["東京", -1765863102], ["👩‍💻", -1974302080],
  ]) {
    for (const n of [1, 17, 8192, 2147483647])
      assert.equal(hash(key, n), (signed & 0x7fffffff) % n);
  }
});
