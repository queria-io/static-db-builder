import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { run, refine } from "../reader.mjs";
import { choose, cost } from "../guard.mjs";
import { bin, fit, reopen } from "./benefit.mjs";
import { workspace, buildLibrary } from "../../../.sdb/v138/benchmarks/partitioning/runner.mjs";
import { digest } from "../../partitioning/datasets.mjs";
import { mixes, sampleQueries } from "../../partitioning/queries.mjs";
import { first, details } from "../../sizing-validation/common.mjs";
import { transport } from "../../sizing-validation/transport.mjs";

const [, , name, output, primary] = process.argv;
assert.ok(["jp", "books", "airports", "es", "tight"].includes(name));
assert.ok(process.execArgv.some(v => v.endsWith("reader.mjs")));
const root = join(import.meta.dirname, "../../../.sdb/hold");
const maxFiles = name === "tight" ? 2000 : 95000;
const labels = ["typing", "lookup"];
async function input() {
  if (!["es", "tight"].includes(name))
    return JSON.parse(await readFile(join(root, name + ".json")));
  const engine = await DuckDBInstance.create(":memory:");
  const db = await engine.connect();
  try {
    const data = await db.runAndReadAll(`select replace(page_title, '_', ' ')
      from read_csv(?, delim='\\t', header=true, quote='', escape='', all_varchar=true)
      where page_title is not null
      qualify row_number() over (order by md5(page_title), page_title) <= 40000 order by page_title`,
    [join(root, "es.tsv")]);
    assert.equal(data.getRows().length, 40000);
    return data.getRows().map(([title]) => ({ title }));
  } finally { db.closeSync(); engine.closeSync(); }
}
const rows = await input();
const texts = rows.map(r => r.title.normalize("NFKC").toLowerCase());
const categories = rows.map(r => r.category);
const seen = new Set();
function draws(seed, count) {
  const stage = labels.flatMap((mix, i) => {
    const list = [];
    for (const { text, category } of sampleQueries(texts, mixes[mix], 1500, seed + i, categories)) {
      if (seen.has(text)) continue;
      const ids = [];
      for (let j = 0; j < texts.length && ids.length < 20; j++)
        if ((!category || categories[j] === category) && texts[j].includes(text)) ids.push(j + 1);
      list.push({ mix, text, category, ids, index: list.length });
      if (list.length === count) break;
    }
    assert.equal(list.length, count);
    return list;
  });
  for (const q of stage) seen.add(q.text);
  return stage;
}
const training = draws(13611, 300);
const gate = draws(13621, 60);
const sample = draws(13631, 300);
const report = { name, maxFiles, rows: rows.length, sha256: digest(rows), queries: digest(sample),
  training: digest(training), gate: digest(gate), node: process.version, targeted: [] };
const work = await workspace(rows);
const builds = {};
const triggers = new Map();
async function measure(key, q, link) {
  const { dir, search } = builds[key];
  const state = { cap: key !== "auto", extra: 0, partial: 0, decide(df, batch, files) {
    state.key = bin(df, batch, files);
    if (key === "wave") return refine(df, batch, files);
    if (key === "expected") return reopen(report.model[state.key]);
    return key === "complete";
  } };
  let active = 0;
  const rounds = [];
  const result = await run(state, () => first(search, q, async path => {
    if (!active++) rounds.push(0);
    rounds[rounds.length - 1]++;
    const file = join(dir, "public", path);
    try { return await (link ? link.read(file) : readFile(file)); }
    finally { active--; }
  }));
  const trace = { ...result, rounds };
  return { key: state.key, bytes: result.bytes, gets: result.gets, h1: cost(trace, 6),
    h2: cost(trace, 32), extra: state.extra, partial: state.partial, us: Math.round(result.ms * 1000) };
}
async function train() {
  const pairs = [];
  for (const q of training) {
    const hard = await measure("hard", q);
    if (!hard.key) continue;
    const complete = await measure("complete", q);
    assert.equal(complete.extra, 1);
    pairs.push({ key: hard.key, hash: digest(q.text), hard, complete });
  }
  report.pairs = pairs;
  report.model = fit(pairs);
}
async function evaluate(key, stage) {
  const result = {};
  for (const mix of labels) {
    const reads = [];
    for (const q of stage) if (q.mix === mix) {
      const v = await measure(key, q);
      reads.push(v);
      if (stage === sample && v.extra) {
        const entry = triggers.get(q) ?? { hash: digest(q.text), mix, index: q.index,
          expected: false, wave: false, key: v.key, h1: [], h2: [] };
        entry[key] = true;
        triggers.set(q, entry);
      }
    }
    const totals = Object.fromEntries(["bytes", "gets", "h1", "h2", "extra", "partial"]
      .map(k => [k, reads.reduce((sum, v) => sum + v[k], 0)]));
    result[mix] = { ...totals, bodies: reads.map(v => v.bytes) };
  }
  return result;
}
async function timed() {
  const queries = sample.filter(q => q.index % 12 === Math.floor(q.index / 12) % 2);
  assert.equal(queries.length, 50);
  const targeted = primary ? [] : sample.filter(q => triggers.has(q)).slice(0, 25);
  report.targeted = targeted.map(q => triggers.get(q));
  report.triggers = sample.filter(q => triggers.has(q)).map(q => {
    const { hash, mix, index, key, expected, wave } = triggers.get(q);
    return { hash, mix, index, key, expected, wave };
  });
  for (const p of ["h1", "h2"]) {
    const link = await transport(p);
    try {
      const manifest = join(builds[primary ? "trips" : "auto"].dir, "public/sdb/manifest.json");
      await Promise.all(Array.from({ length: 6 }, () => link.read(manifest)));
      const keys = [primary ? "trips" : "auto", "expected"];
      for (const key of keys) {
        await measure(key, queries[0], link);
        report[key][p] = [];
      }
      for (const pass of [0, 1]) {
        for (const q of queries) for (const k of pass ? keys.toReversed() : keys) {
          const v = await measure(k, q, link);
          assert.equal(v.bytes, report[k].evaluation[q.mix].bodies[q.index]);
          report[k][p].push(v.us);
        }
        console.error(name, p, pass);
      }
      for (const pass of [0, 1]) for (const q of targeted) {
        const entry = triggers.get(q);
        const pair = [];
        for (const k of pass ? ["complete", "hard"] : ["hard", "complete"]) {
          const v = await measure(k, q, link);
          const ref = k === "hard" ? k : entry.expected ? "expected" : "wave";
          assert.equal(v.bytes, report[ref].evaluation[q.mix].bodies[q.index]);
          pair[Number(k === "complete")] = v.us;
        }
        entry[p].push(pair);
      }
    } finally { link.close(); }
  }
}
try {
  for (const [key, setting] of [["auto"], ["expected", { joint: true, bounded: true, excess: 1, trip: 100000 }],
    ["trips", { excess: 1, trip: 100000 }]]) {
    if (primary && key === "auto") continue;
    builds[key] = await buildLibrary(work, "auto", setting, { maxFiles, timeout: 600000 });
    report[key] = details(builds[key]);
  }
  builds.hard = builds.wave = builds.complete = builds.expected;
  if (primary) {
    // Exploratory direct comparison. Reuse the frozen training decisions.
    const prior = JSON.parse(await readFile(primary));
    for (const k of ["name", "training", "queries", "gate", "sha256", "maxFiles"])
      assert.equal(report[k], prior[k]);
    report.model = prior.model;
    for (const k of ["trips", "expected"]) {
      for (const field of ["buckets", "indexBytes", "files"])
        assert.deepEqual(report[k][field], prior[k][field]);
      report[k].evaluation = prior[k].evaluation;
    }
  } else {
    await train();
    for (const key of ["auto", "expected"]) report[key].calibration = await evaluate(key, gate);
    report.selected = choose(report.auto, report.expected, maxFiles) ? "expected" : "auto";
    console.error(name, rows.length, report.selected, report.model);
    for (const key of ["auto", "expected", "wave", "hard", "trips"]) {
      report[key] ??= {};
      const e = report[key].evaluation = await evaluate(key, sample);
      console.error(key, e.typing.bytes, e.lookup.bytes, e.typing.extra, e.lookup.extra);
    }
  }
  await timed();
  await writeFile(output, JSON.stringify(report) + "\n", { flag: "wx" });
} finally { await work.close(); }
