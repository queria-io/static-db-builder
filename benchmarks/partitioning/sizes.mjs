// node benchmarks/partitioning/sizes.mjs <development|second|final|holdout> <dataset> <new report>
// Compares "auto" with shared files sized by the break-even rule. All reads are real.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { datasets, digest } from "./datasets.mjs";
import { openIndex } from "./index.mjs";
import { buildLibrary, readLibrary, workspace } from "./library.mjs";
import { mixes, resolve, sampleQueries, stopsOf } from "./queries.mjs";

const [, , group, name, report] = process.argv;
assert.ok(datasets[group]?.[name] && report, "Expected a group, a dataset and a new report path");
const k = 20;
const perMix = 300;
const seeds = { typing: 22, lookup: 33 };
const networks = { fast: { rtt: 20, mbps: 100 }, mobile: { rtt: 60, mbps: 20 }, slow: { rtt: 150, mbps: 5 } };

const sum = (values) => values.reduce((a, b) => a + b, 0);
const quantile = (values, q) => values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))];
const round = (value) => Math.round(value * 1000) / 1000;
const bytesOf = (page) => page.manifest + page.dictionary + page.filters + page.postings;

/** One connection that starts with ten packets for each round trip and doubles, with headers. */
function wait(rounds, { rtt, mbps }, headers = 300) {
  let window = 14600, ms = 0;
  for (const files of rounds) {
    let left = sum(files) + headers * files.length;
    const transfer = (left * 8) / (mbps * 1000);
    let trips = 1;
    for (; left > window; window *= 2, trips++) left -= window;
    ms += rtt + Math.max(transfer, (trips - 1) * rtt);
  }
  return ms;
}

const rows = await datasets[group][name]();
const index = await openIndex(rows);
const categories = index.categorized ? rows.map((row) => row.category) : undefined;
const queries = Object.entries(seeds).flatMap(([mix, seed]) =>
  sampleQueries(index.texts, mixes[mix], perMix, seed, categories)
    .map((query) => ({ mix, ...resolve(index, query, k, categories) })));
const terms = index.lists.size;
await index.close();

const work = await workspace(rows);
const settings = {};
let auto;
for (const [setting, excess] of [["auto"], ["excess 1", 1], ["excess 2", 2]]) {
  const built = await buildLibrary(work, "auto", excess);
  const seen = new Map();
  const reads = [];
  for (const query of queries) {
    const key = JSON.stringify([query.text, query.category]);
    if (!seen.has(key)) seen.set(key, await readLibrary(built, query, k));
    reads.push(seen.get(key));
  }
  auto ??= reads;
  const { files, indexBytes, buildMs, peakMB, chosen, manifest } = built;
  const { tables } = manifest.engines.parquet.metadata;
  const shared = Object.fromEntries(Object.entries(tables)
    .map(([table, { buckets }]) => [table.match(/[^.]+$/)[0], buckets]));
  settings[setting] = { files, indexBytes, buildMs, peakMB, chosen, shared, mixes: {} };
  for (const mix of Object.keys(seeds)) {
    const at = queries.flatMap((query, i) => query.mix === mix ? [i] : []);
    const total = (read) => sum(at.map((i) => read(reads[i], queries[i])));
    const ratios = at.map((i) => bytesOf(reads[i][0]) / bytesOf(auto[i][0]));
    settings[setting].mixes[mix] = {
      bytes: {
        first: total(([page]) => bytesOf(page)),
        0.25: Math.round(total((pages, query) => sum(stopsOf(query, 0.25).map(([, weight], j) => weight * bytesOf(pages[j]))))),
        full: total((pages) => bytesOf(pages.at(-1))),
      },
      parts: Object.fromEntries(["manifest", "dictionary", "filters", "postings"].map((part) =>
        [part, total(([page]) => page[part])])),
      requests: total(([page]) => sum(page.waits.map((files) => files.length))),
      rounds: total(([page]) => page.waits.length),
      // Each query against "auto": how many got better or worse, and by how much at worst.
      perQuery: { p5: round(quantile(ratios, 0.05)), p50: round(quantile(ratios, 0.5)), p95: round(quantile(ratios, 0.95)),
        max: round(Math.max(...ratios)), over10: ratios.filter((r) => r > 1.1).length,
        maxAnyPage: round(Math.max(...at.flatMap((i) => reads[i].map((page, j) => bytesOf(page) / bytesOf(auto[i][j]))))) },
      latency: Object.fromEntries(Object.entries(networks).map(([key, network]) => {
        const times = at.map((i) => wait(reads[i][0].waits, network));
        return [key, { p50: round(quantile(times, 0.5)), p95: round(quantile(times, 0.95)) }];
      })),
    };
  }
  const { typing, lookup } = settings[setting].mixes;
  const base = settings.auto.mixes;
  console.error(name, setting, files, "files", (indexBytes / 1e6).toFixed(2), "MB", buildMs, "ms", JSON.stringify(shared),
    ...[[typing, base.typing], [lookup, base.lookup]].map(([a, b]) => JSON.stringify({
      first: round(a.bytes.first / b.bytes.first), full: round(a.bytes.full / b.bytes.full), req: round(a.requests / b.requests),
      rounds: round(a.rounds / b.rounds), max: a.perQuery.max, over10: a.perQuery.over10, p95: a.latency.mobile.p95 / b.latency.mobile.p95, p50: a.latency.mobile.p50 / b.latency.mobile.p50 })));
}
await work.close();
await writeFile(report, JSON.stringify({ name, rows: rows.length, sha256: digest(rows), node: process.version,
  categorized: categories !== undefined, terms, networks, settings }, null, 1) + "\n", { flag: "wx" });
