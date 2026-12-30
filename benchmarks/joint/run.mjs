import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { DuckDBInstance } from "@duckdb/node-api";
import { run } from "./reader.mjs";
import { cost, choose } from "./guard.mjs";
import { datasets, digest } from "../../.sdb/v138/benchmarks/partitioning/datasets.mjs";
import { workspace, buildLibrary, readLibrary } from "../../.sdb/v138/benchmarks/partitioning/runner.mjs";
import { queries, first, details } from "../sizing-validation/common.mjs";
import { mixes, sampleQueries } from "../partitioning/queries.mjs";
import { transport } from "../sizing-validation/transport.mjs";

const [, , name, output] = process.argv;
const [n, limit] = name.split("-").map(Number);
const maxFiles = limit || 95000;
const bounded = process.argv.includes("--bounded");
assert.ok(process.execArgv.some(arg => arg.endsWith("reader.mjs")), "Preload reader.mjs");
async function large() {
  assert.ok([100000, 1000000].includes(n) && [2000, 20000].includes(limit));
  const engine = await DuckDBInstance.create(":memory:");
  const db = await engine.connect();
  try {
    const file = join(import.meta.dirname, "../partitioning/data/dewiki-titles.tsv");
    const result = await db.runAndReadAll(`select replace(page_title, '_', ' ')
      from read_csv(?, delim='\\t', header=true, quote='', escape='', all_varchar=true)
      qualify row_number() over (order by md5(page_title), page_title) <= ${n} order by page_title`, [file]);
    const data = result.getRows().map(([title]) => ({ title }));
    assert.equal(data.length, n);
    return data;
  } finally {
    db.closeSync();
    engine.closeSync();
  }
}
const rows = await (n ? large() : name === "nga" ? datasets.unseen.nga() : datasets.holdout[name]());
const texts = rows.map(row => row.title.normalize("NFKC").toLowerCase());
const categories = rows.map(row => row.category);
const sample = queries(rows, 300);
const seen = new Set(sample.map(q => q.text));
const mixNames = ["typing", "lookup"];
function scan(q, all = false) {
  const ids = [];
  for (let i = 0; i < texts.length && (all || ids.length < 20); i++)
    if ((!q.category || categories[i] === q.category) && texts[i].includes(q.text)) ids.push(i + 1);
  return { ...q, ids };
}
const calibration = mixNames.flatMap((mix, i) => {
  const list = [];
  for (const q of sampleQueries(texts, mixes[mix], 600, 13401 + i, categories)) {
    if (seen.has(q.text)) continue;
    seen.add(q.text);
    list.push(scan({ ...q, mix }));
    if (list.length === 60) break;
  }
  assert.equal(list.length, 60);
  return list;
});
const report = { ...(bounded && { bounded }), h2Width: 32, name, maxFiles, rows: rows.length, sha256: digest(rows), queries: digest(sample),
  calibrationHash: digest(calibration), node: process.version };
const work = await workspace(rows);
const builds = {};
const policy = k => ({ cap: k === "trips" || k === "joint", adaptive: k === "joint", partial: 0, extra: 0 });
async function measure(key, q, link) {
  const { dir, search } = builds[key];
  let active = 0;
  const rounds = [], state = policy(key);
  const result = await run(state, () => first(search, q, async path => {
    if (!active++) rounds.push(0);
    rounds[rounds.length - 1]++;
    const file = join(dir, "public", path);
    try { return await (link ? link.read(file) : readFile(file)); }
    finally { active--; }
  }));
  const trace = { ...result, rounds };
  return { ...result, h1: cost(trace, 6), h2: cost(trace, 32), partial: state.partial, extra: state.extra };
}
const total = (reads, field) => reads.reduce((sum, r) => sum + r[field], 0);
async function evaluate(key, draws, base) {
  const result = {};
  for (const mix of mixNames) {
    const reads = [];
    for (const q of draws) if (q.mix === mix) reads.push(await measure(key, q));
    const summary = Object.fromEntries(["bytes", "dictionary", "gets", "h1", "h2", "partial", "extra"]
      .map(k => [k, total(reads, k)]));
    if (base) {
      const ratios = reads.map((v, i) => v.bytes / base[mix][i]);
      summary.over10 = ratios.filter(v => v > 1.1).length;
      summary.max = Math.max(...ratios);
      summary.worst = ratios.indexOf(summary.max);
    }
    result[mix] = { ...summary, bodies: reads.map(r => r.bytes) };
  }
  return result;
}
async function timed() {
  const draws = sample.filter(q => q.index % 12 === Math.floor(q.index / 12) % 2);
  assert.equal(draws.length, 50);
  for (const protocol of ["h1", "h2"]) {
    const link = await transport(protocol);
    try {
      const keys = ["auto", "joint"];
      const manifest = join(builds.auto.dir, "public/sdb/manifest.json");
      await Promise.all(Array.from({ length: 6 }, () => link.read(manifest)));
      for (const key of keys) {
        await measure(key, draws[0], link);
        report[key][protocol] = [];
      }
      for (const trial of [0, 1]) {
        for (const q of draws) for (const key of trial ? keys.toReversed() : keys) {
          const v = await measure(key, q, link);
          assert.equal(v.bytes, report[key].evaluation[q.mix].bodies[q.index]);
          report[key][protocol].push(Math.round(v.ms * 1000));
        }
        console.error(name, protocol, trial);
      }
    } finally { link.close(); }
  }
}
try {
  for (const [key, setting] of [["auto"], ["joint", { excess: 1, trip: 100000, joint: true, bounded }]]) {
    builds[key] = await buildLibrary(work, "auto", setting, { maxFiles, timeout: 600000 });
    report[key] = { ...details(builds[key]), calibration: await evaluate(key, calibration) };
  }
  report.selected = choose(report.auto, report.joint, maxFiles) ? "joint" : "auto";
  console.error(name, "selected", report.selected);
  builds.uncapped = builds.joint;
  report.uncapped = {};
  builds.trips = await buildLibrary(work, "auto", { excess: 1, trip: 100000 }, { maxFiles, timeout: 600000 });
  report.trips = details(builds.trips);
  let base;
  const full = n ? [] : sample.filter(q => q.index < 10 || (name === "nga" && q.mix === "lookup" && q.index === 229))
    .map(q => scan(q, true));
  for (const key of ["auto", "joint", "uncapped", "trips"]) {
    const data = report[key].evaluation = await evaluate(key, sample, base);
    base ??= Object.fromEntries(mixNames.map(m => [m, data[m].bodies]));
    let pages = 0;
    for (const q of full) pages += (await run(policy(key), () => readLibrary(builds[key], q, 20))).length;
    report[key].pages = pages;
    console.error(name, key, data.typing.bytes, data.lookup.bytes, pages);
  }
  if (!n && !process.argv.includes("--local")) await timed();
  await writeFile(output, JSON.stringify(report) + "\n", { flag: "wx" });
} finally { await work.close(); }
