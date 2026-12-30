// Run each corpus in a separate process. See PLAN.md for the frozen comparison.
import { loopback } from "./http.mjs";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { datasets, digest } from "../partitioning/datasets.mjs";
import { buildLibrary, readLibrary, workspace } from "../partitioning/library.mjs";
import { mixes, sampleQueries } from "../partitioning/queries.mjs";

async function postal() {
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    const result = await db.runAndReadAll(`select column06 || column07 || column08 as title
      from read_csv(?, header=false, all_varchar=true) order by md5(title), title limit 40000`,
      [join(import.meta.dirname, "../partitioning/data/postal.csv")]);
    return result.getRows().map(([title]) => ({ title }));
  } finally {
    db.closeSync();
    instance.closeSync();
  }
}

function queries(rows) {
  const texts = rows.map(row => row.title.normalize("NFKC").toLowerCase());
  const categories = rows.map(row => row.category);
  const draw = (mix, count, seed) => sampleQueries(texts, mixes[mix], count, seed, categories);
  const seen = new Set(("京都 島県 岡県 川市 栃木 上市 北海道 京都府 福島県 奈良県 阜県岐 津軽郡 " +
    "海道 都府 市中 井県 市以 木市 新潟県 府京都 青森県 中央区 都市右 川県輪").split(" "));
  for (const [mix, seed] of [["typing", 11], ["typing", 22], ["lookup", 33]])
    for (const q of draw(mix, 300, seed)) seen.add(q.text);
  return ["typing", "lookup"].map((mix, i) => {
    const chosen = [];
    for (const q of draw(mix, 3000, i ? 13433 : 13422)) {
      if (seen.has(q.text)) continue;
      seen.add(q.text);
      const ids = texts.flatMap((text, j) =>
        text.includes(q.text) && (!q.category || categories[j] === q.category) ? [j + 1] : []);
      chosen.push({ ...q, ids });
      if (chosen.length === 300) break;
    }
    assert.equal(chosen.length, 300);
    return chosen;
  });
}

async function run(rows, samples, mode) {
  const work = await workspace(rows);
  let server;
  try {
    const stats = join(work.root, "plan.json");
    process.env.SDB_RESEARCH_MODE = mode;
    process.env.SDB_RESEARCH_STATS = stats;
    process.env.NODE_OPTIONS = "--import=" + new URL("./preload.mjs", import.meta.url).href;
    const built = await buildLibrary(work, "auto");
    const plan = JSON.parse(await readFile(stats));
    assert.equal(plan.rows, built.chosen);
    if (process.argv.includes("--http")) server = await loopback();
    const read = server?.read ?? readFile;
    const traces = [];
    for (const group of samples) {
      const groupReads = [];
      for (const q of group) {
        const requests = [];
        const pages = await readLibrary(built, q, 20, async path => {
          requests.push(path);
          return read(join(built.dir, "public", path));
        });
        assert.equal(pages.length, Math.max(1, Math.ceil(q.ids.length / 20)));
        // Dictionary, filter directory and manifest are fetched on page one.
        const fixed = requests.length - pages.at(-1).requests;
        groupReads.push(pages.map(p => ({
          bytes: p.postings + p.dictionary + p.filters + p.manifest,
          requests: p.requests + fixed, posting: p.postings, dictionary: p.dictionary,
          filters: p.filters, manifest: p.manifest,
        })));
      }
      traces.push(groupReads);
    }
    const { files, indexBytes, buildMs, peakMB } = built;
    return { mode, ...plan, files, indexBytes, buildMs, peakMB, traces };
  } finally {
    server?.close();
    await work.close();
  }
}

function summarize(traces, reference) {
  let worst = 0, moreReads = 0, worstQuery, worstPage;
  for (const [i, pages] of traces.entries()) {
    assert.equal(pages.length, reference[i].length);
    for (const [j, page] of pages.entries()) {
      const base = reference[i][j];
      const ratio = page.bytes / base.bytes;
      if (ratio > worst) {
        worst = ratio;
        worstQuery = i + 1;
        worstPage = j + 1;
      }
      moreReads = Math.max(moreReads, page.requests - base.requests);
    }
  }
  const totals = index => Object.fromEntries(Object.keys(traces[0][0]).map(key =>
    [key, traces.reduce((sum, pages) => sum + pages.at(index)[key], 0)]));
  return { first: totals(0), full: totals(-1), worst, worstQuery, worstPage, moreReads };
}

const [, , name, output] = process.argv;
const rows = await (name === "postal" ? postal() : datasets.final[name]());
assert.equal(rows.length, 40000);
const samples = queries(rows);
const reports = [];
let reference;
for (const mode of ["auto", "32", "82", "df", "uniform", "weighted"]) {
  const timeout = setTimeout(() => { throw Error("Ten minute run limit"); }, 600000);
  const { traces, ...report } = await run(rows, samples, mode);
  clearTimeout(timeout);
  reference ??= traces;
  for (const key of ["rows", "buckets", "shortKeys"])
    if (reports.length) assert.equal(report[key], reports[0][key]);
  if (mode === "uniform" || mode === "weighted") assert.equal(report.promotions, reports[3].promotions);
  report.feasible = report.files <= 20000 && report.indexBytes <= 256 * 1024 ** 2;
  report.typing = summarize(traces[0], reference[0]);
  report.lookup = summarize(traces[1], reference[1]);
  reports.push(report);
  console.error(name, mode, report.files, report.typing.first.bytes, report.lookup.first.bytes);
}
await writeFile(output, JSON.stringify({
  name, transport: process.argv.includes("--http") ? "http" : "local", node: process.version, sha256: digest(rows), queries: digest(samples), reports,
}, null, 2) + "\n", { flag: "wx" });
