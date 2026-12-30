// node --import ./capped.mjs trips.mjs <group> <dataset> <new report>
// Compares "auto" with rules that count round trips as well as bytes. All reads are real.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { datasets, digest } from "./datasets.mjs";
import { openIndex } from "./index.mjs";
import { buildLibrary, readLibrary, workspace } from "./library.mjs";
import { mixes, resolve, sampleQueries } from "./queries.mjs";

const [, , group, name, report] = process.argv;
assert.ok(datasets[group]?.[name] && report, "Expected a group, a dataset and a new report path");
const trip = 100_000;
/** What the writer does, and how many dictionary files the client may read for one search. */
const candidates = {
  auto: [undefined],
  "excess 1": [1],
  "excess 1, six files": [1, 6],
  "round trips": [{ excess: 1, trip }, 6],
};
const networks = { mobile: [80, 10], fast: [20, 100], slow: [200, 2] };
const protocols = { h1: 6, h2: Infinity };

const sum = (values) => values.reduce((a, b) => a + b, 0);
const quantile = (values, q) => values.toSorted((a, b) => a - b)[Math.floor(values.length * q)];
const round = (value) => Math.round(value * 1000) / 1000;
const bytesOf = (page) => page.manifest + page.dictionary + page.filters + page.postings;

/** Each round of files that wait for each other costs a trip for every `atOnce` of them, and its bytes. */
export const time = (rounds, atOnce, [rtt, mbps]) => sum(rounds.map((files) =>
  Math.max(1, Math.ceil(files.length / atOnce)) * rtt + ((sum(files) + 300 * files.length) * 8) / (mbps * 1000)));

const rows = await datasets[group][name]();
const index = await openIndex(rows);
const categories = index.categorized ? rows.map((row) => row.category) : undefined;
const queries = Object.entries({ typing: 22, lookup: 33 }).flatMap(([mix, seed]) =>
  sampleQueries(index.texts, mixes[mix], 300, seed, categories)
    .map((query) => ({ mix, ...resolve(index, query, 20, categories) })));
await index.close();

const work = await workspace(rows);
const settings = {};
let auto, built, builtFor;
for (const [setting, [excess, cap]] of Object.entries(candidates)) {
  if (!built || builtFor !== excess) [built, builtFor] = [await buildLibrary(work, "auto", excess), excess];
  globalThis.sdbCap = cap;
  const seen = new Map();
  const reads = [];
  for (const query of queries) {
    const key = JSON.stringify([query.text, query.category]);
    if (!seen.has(key)) {
      const pages = await readLibrary(built, query, 20);
      seen.set(key, { first: pages[0], last: pages.at(-1) });
    }
    reads.push(seen.get(key));
  }
  auto ??= reads;
  const shared = Object.fromEntries(Object.entries(built.manifest.engines.parquet.metadata.tables)
    .map(([table, { buckets }]) => [table.match(/[^.]+$/)[0], buckets]));
  const result = settings[setting] = { files: built.files, indexBytes: built.indexBytes, buildMs: built.buildMs,
    blockRows: built.chosen, shared, mixes: {} };
  for (const mix of Object.keys(mixes)) {
    const at = queries.flatMap((query, i) => query.mix === mix ? [i] : []);
    const share = (ratio) => round(at.filter((i) => ratio(i) > 1.1).length / at.length);
    const byteRatio = (i) => bytesOf(reads[i].first) / bytesOf(auto[i].first);
    result.mixes[mix] = {
      first: sum(at.map((i) => bytesOf(reads[i].first))),
      all: sum(at.map((i) => bytesOf(reads[i].last))),
      parts: Object.fromEntries(["manifest", "dictionary", "filters", "postings"].map((part) =>
        [part, sum(at.map((i) => reads[i].first[part]))])),
      requests: sum(at.map((i) => sum(reads[i].first.waits.map((files) => files.length)))),
      rounds: sum(at.map((i) => reads[i].first.waits.length)),
      over10: share(byteRatio),
      worst: round(Math.max(...at.map(byteRatio))),
      times: Object.fromEntries(Object.entries(protocols).flatMap(([protocol, atOnce]) =>
        Object.entries(networks).map(([key, network]) => {
          const of = (set, i) => time(set[i].first.waits, atOnce, network);
          const values = at.map((i) => of(reads, i));
          return [protocol + " " + key, { mean: round(sum(values) / at.length), p95: round(quantile(values, 0.95)),
            over10: share((i) => of(reads, i) / of(auto, i)) }];
        }))),
    };
  }
  console.error(name, setting, built.files, "files, blocks of", built.chosen, JSON.stringify(shared));
}
await work.close();
await writeFile(report, JSON.stringify({ name, rows: rows.length, sha256: digest(rows), node: process.version,
  categorized: categories !== undefined, columns: 2 + (categories ? 1 : 0) + (rows[0].more?.length ?? 0), networks, settings }, null, 1) + "\n", { flag: "wx" });
