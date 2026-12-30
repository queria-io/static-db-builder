// node benchmarks/partitioning/experiment.mjs <development|final> <dataset> <new report>
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { datasets, digest } from "./datasets.mjs";
import { openIndex } from "./index.mjs";
import { buildLibrary, readLibrary, workspace } from "./library.mjs";
import { blocks, latency, linear, optimal, traverse, uniform } from "./model.mjs";
import { mixes, resolve, sampleQueries, stopsOf } from "./queries.mjs";
import { continuing, fixedSizes, rules, trainingSurvival } from "./rules.mjs";

const [, , group, name, report] = process.argv;
assert.ok(datasets[group]?.[name] && report, "Expected development or final, a dataset and a new report path");
const k = 20;
const perMix = 300;
const seeds = { training: 11, typing: 22, lookup: 33 };
// 20,000 files for the index, half of them for posting files.
const fileBudget = 10000;
const networks = { fast: { rtt: 20, mbps: 100 }, mobile: { rtt: 60, mbps: 20 }, slow: { rtt: 150, mbps: 5 } };
const traced = ["auto", "growing", "auto growing"];
const repeats = [0, 0.25, 0.5, 0.75];

const sum = (values) => values.reduce((a, b) => a + b, 0);
const quantile = (values, q) => values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))];
const round = (value) => Math.round(value * 1000) / 1000;

const rows = await datasets[group][name]();
const index = await openIndex(rows);
const { texts, lists } = index;
const categories = index.categorized ? rows.map((row) => row.category) : undefined;
const draw = (mix, seed) => sampleQueries(texts, mixes[mix], perMix, seed, categories)
  .map((query) => resolve(index, query, k, categories));
const training = draw("typing", seeds.training);
const evaluation = { typing: draw("typing", seeds.typing), lookup: draw("lookup", seeds.lookup) };
const history = Map.groupBy(training.filter((query) => query.term), (query) => query.term);
const { header, row } = await index.calibrate();

// 1. Real indexes, read by the real client.
const work = await workspace(rows);
const queries = Object.values(evaluation).flat();
const library = {};
for (const setting of ["auto", "omitted", ...fixedSizes]) {
  const built = await buildLibrary(work, setting);
  // Every query runs against "auto", and every third against the other settings. A repeated query
  // reads the same files.
  const seen = new Map();
  const reads = [];
  for (const [i, query] of queries.entries()) {
    if (setting !== "auto" && i % 3) {
      reads.push(undefined);
      continue;
    }
    const key = JSON.stringify([query.text, query.category]);
    if (!seen.has(key)) seen.set(key, await readLibrary(built, query, k));
    assert.equal(seen.get(key).length, query.ends.length, query.text);
    reads.push(seen.get(key));
  }
  const { files, indexBytes, buildMs, peakMB, chosen, manifest } = built;
  const { tables } = manifest.engines.parquet.metadata;
  const buckets = Object.entries(tables).find(([table]) => table.endsWith(".rare"))[1].buckets;
  library[setting] = { files, indexBytes, buildMs, peakMB, chosen, buckets, reads,
    manifestBytes: JSON.stringify(manifest).length };
  console.error(name, setting, chosen ?? "", files, "files", buildMs, "ms");
}
await work.close();
// Everything that does not depend on the cuts: manifest, dictionary and filter directory.
const other = new Map(queries.map((query, i) => {
  const [first] = library.auto.reads[i];
  return [query, { start: first.manifest, terms: first.dictionary, filters: first.filters }];
}));

// 2. The rules, with the real size of every file they read.
const { chosen: auto, buckets } = library.auto;
// contains() gives a list its own file above a quarter of the read target. Shorter ones share files.
const ownFile = Math.floor((16 * 1024) / row);
const isShared = (cuts, n) => cuts.length === 1 && n <= ownFile;
const sizes = [...lists].map(([term, list]) => ({ term, n: list.length }));

let autoFitted = auto;
function fit(rule) {
  for (let scale = 1; ; scale *= 2) {
    const make = rule({ header, row, auto, autoFitted, scale, history });
    const known = new Map();
    const cutsOf = (list) => known.get(list.term) ?? known.set(list.term, make(list)).get(list.term);
    const files = buckets + sum(sizes.map(({ term, n }) => {
      const cuts = cutsOf({ term, n });
      return isShared(cuts, n) ? 0 : cuts.length;
    }));
    if (files <= fileBudget || scale > 1024) return { cutsOf, files, scale };
  }
}

async function measure(rule, queries, cutsOf) {
  const shared = (term, n) => isShared(cutsOf({ term, n }), n);
  const results = [];
  for (const query of queries) {
    const { term, n, ends } = query;
    const { start, terms, filters } = other.get(query);
    let pages = ends.map(() => ({ bytes: 0, requests: 0, rounds: 0, largest: 0, waits: [] }));
    if (term) {
      const cuts = cutsOf({ term, n });
      const at = shared(term, n)
        ? new Map([[0, await index.bucketSize(term, buckets, rule, shared)]])
        : await index.sizes(term, cuts);
      const list = lists.get(term);
      const skip = query.category && cuts.length > 1
        ? (a, b) => !list.slice(a, b).some((i) => categories[i] === query.category) : undefined;
      pages = traverse(shared(term, n) ? [0] : cuts, n, (a) => at.get(a), ends, { skip });
    }
    const lookups = [[terms], ...(filters ? [[filters]] : [])];
    results.push({ query, fixed: start + terms + filters, lookups, pages });
  }
  return results;
}

function summarize(results) {
  const expected = (q) => sum(results.map(({ query, fixed, pages }) =>
    fixed + sum(stopsOf(query, q).map(([, weight], j) => weight * pages[j].bytes))));
  const full = (field) => sum(results.map(({ pages }) => pages.at(-1)[field]));
  const first = (field) => sum(results.map(({ pages }) => pages[0][field]));
  const wait = (network, all) => {
    const times = results.map(({ lookups, pages }) =>
      latency([...lookups, ...(all ? pages : pages.slice(0, 1)).flatMap((page) => page.waits)], network));
    return { p50: round(quantile(times, 0.5)), p95: round(quantile(times, 0.95)) };
  };
  const fixed = sum(results.map((r) => r.fixed));
  return {
    fixedBytes: fixed,
    bytes: { ...Object.fromEntries(repeats.map((q) => [q, Math.round(expected(q))])), full: fixed + full("bytes") },
    requests: { first: first("requests"), full: full("requests") },
    rounds: { first: first("rounds"), full: full("rounds") },
    largestRound: Math.max(...results.map(({ pages }) => pages.at(-1).largest)),
    first: Object.fromEntries(Object.entries(networks).map(([key, network]) => [key, wait(network, false)])),
    full: Object.fromEntries(Object.entries(networks).map(([key, network]) => [key, wait(network, true)])),
  };
}

const parts = {
  all: () => true,
  filtered: (query) => query.category,
  long: (query) => query.n > ownFile,
};
autoFitted = auto * fit(rules.auto).scale;
const outcome = {};
for (const [rule, make] of Object.entries(rules)) {
  const { cutsOf, files, scale } = fit(make);
  const feasible = files <= fileBudget;
  const fixed = rule.startsWith("fixed");
  outcome[rule] = { files, scale: fixed ? 1 : scale, feasible,
    indexMB: round((header * files + row * index.postings) / 1e6), mixes: {} };
  for (const [mix, queries] of Object.entries(evaluation)) {
    const results = await measure(rule, queries, cutsOf);
    outcome[rule].mixes[mix] = Object.fromEntries(Object.entries(parts)
      .map(([part, keep]) => [part, results.filter(({ query }) => keep(query))])
      .filter(([, chosen]) => chosen.length)
      .map(([part, chosen]) => [part, { queries: chosen.length, ...summarize(chosen) }]));
    // 3. How far the model is from the real client, for the settings that both have.
    const real = library[rule === "auto" ? auto * scale : fixed ? rule.slice(6) : ""];
    // First pages for http.mjs to repeat over a socket.
    if (mix === "lookup" && traced.includes(rule))
      outcome[rule].traces = results.slice(0, 60).map(({ lookups, pages }) => [...lookups, ...pages[0].waits]);
    if (real) {
      const offset = mix === "typing" ? 0 : perMix;
      const pairs = results.map(({ pages }, i) => [pages, real.reads[offset + i]]).filter(([, read]) => read);
      const error = (at) => {
        const seen = pairs.map(([a, b]) => [a.at(at).bytes, b.at(at).postings]);
        const each = seen.filter(([, b]) => b).map(([a, b]) => Math.abs(a - b) / b);
        return { total: round(sum(seen.map(([a]) => a)) / sum(seen.map(([, b]) => b)) - 1),
          p50: round(quantile(each, 0.5)), p95: round(quantile(each, 0.95)), max: round(Math.max(...each)) };
      };
      outcome[rule].mixes[mix].error = { first: error(0), full: error(-1),
        requests: pairs.filter(([a, b]) => a.at(-1).requests !== b.at(-1).requests).length };
    }
  }
  console.error(name, rule, files, "files", outcome[rule].mixes.lookup.all.bytes[0], outcome[rule].mixes.lookup.all.bytes.full);
}

// 4. Lower bounds for dedicated files under the linear size, on the queries themselves.
const size = linear(header, row);
const bounds = {};
for (const [mix, queries] of Object.entries(evaluation)) {
  const long = queries.filter((query) => query.n > ownFile);
  const byTerm = Map.groupBy(long, (query) => query.term);
  const cost = (make) => sum([...byTerm].map(([term, queries]) => {
    const { n } = queries[0];
    const S = trainingSurvival(queries, n);
    return queries.length * make({ term, n, S });
  }));
  const under = (cutsOf) => cost(({ term, n, S }) => sum(blocks(cutsOf({ term, n }), n).map(([a, b]) => S[a] * size(a, b))));
  bounds[mix] = {
    queries: long.length,
    // One file for each query, that ends where the query does.
    clairvoyant: Math.round(sum(long.flatMap((query) =>
      stopsOf(query, continuing).map(([t, weight]) => weight * size(0, Math.min(query.n, t + 1)))))),
    // The best cuts for each list, chosen with the evaluated queries.
    oracle: Math.round(cost(({ n, S }) =>
      optimal(n, size, S, { starts: uniform(n, Math.max(1, Math.ceil(n / 1000))) }).cost)),
    ...Object.fromEntries(Object.entries(rules).map(([rule, make]) => [rule, Math.round(under(fit(make).cutsOf))])),
  };
}
await index.close();

const settings = Object.fromEntries(Object.entries(library).map(([setting, { reads, ...rest }]) => {
  const total = (list, at) => sum(list.filter(Boolean).map((pages) => {
    const page = pages.at(at);
    return page.manifest + page.dictionary + page.filters + page.postings;
  }));
  return [setting, { ...rest, typing: { first: total(reads.slice(0, perMix), 0), full: total(reads.slice(0, perMix), -1) },
    lookup: { first: total(reads.slice(perMix), 0), full: total(reads.slice(perMix), -1) } }];
}));
await writeFile(report, JSON.stringify({
  name, rows: rows.length, sha256: digest(rows), node: process.version, categorized: index.categorized,
  terms: lists.size, postings: index.postings, header: round(header), row: round(row), auto, buckets, ownFile, fileBudget,
  networks, kinds: Object.fromEntries(Object.entries(evaluation).map(([mix, queries]) => [mix,
    { seenTerms: queries.filter((q) => history.has(q.term)).length, long: queries.filter((q) => q.n > ownFile).length,
      noMatch: queries.filter((q) => !q.matches).length }])),
  library: settings, rules: outcome, bounds,
}, null, 1) + "\n", { flag: "wx" });
