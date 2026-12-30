// Secondary HTTP comparison on the same queries and layout decisions.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const dir = process.argv[2] ?? join(import.meta.dirname, "results");
const sum = values => values.reduce((a, b) => a + b, 0);
const p95 = values => values.toSorted((a, b) => a - b)[47];
for (const name of ["jp", "books", "airports", "es", "tight"]) {
  const read = async suffix => JSON.parse(await readFile(join(dir, name + suffix + ".json")));
  const [first, direct] = await Promise.all([read(""), read("-direct")]);
  for (const k of ["name", "maxFiles", "sha256", "training", "gate", "queries", "model"])
    assert.deepEqual(direct[k], first[k]);
  for (const k of ["trips", "expected"]) {
    for (const field of ["files", "indexBytes", "buckets", "evaluation"])
      assert.deepEqual(direct[k][field], first[k][field]);
  }
  for (const p of ["h1", "h2"]) {
    const stats = [];
    for (const i of [0, 1]) {
      const select = k => direct[k][p].filter((_, j) => Math.floor(j % 50 / 25) === i);
      const a = select("trips"), b = select("expected");
      for (const array of [a, b]) {
        assert.equal(array.length, 50);
        assert.ok(array.every(v => Number.isSafeInteger(v) && v > 0));
      }
      stats.push([sum(b) / sum(a), p95(b) / p95(a)].map(x => x.toFixed(4)).join("/"));
    }
    console.log(name, p, "raw/#138 mean/p95 typing,lookup", ...stats);
  }
}
