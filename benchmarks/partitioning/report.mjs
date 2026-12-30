import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const runs = readdirSync(dir).map(f => JSON.parse(readFileSync(join(dir, f))));
if (runs.some(run => run.setting === "minimax")) {
  const expected = ["64", "auto", "minimax", "variable"];
  if (runs.some(run => run.setting === "windows")) expected.push("combined", "dedicated", "windows");
  assert.deepEqual(runs.map(r => String(r.setting)).sort(), expected.sort());
} else assert.equal(runs.length, 11);
const signature = run => [run.dataset, run.sha256, run.results.map(q => [q.limit, q.term, q.df, q.matches])];
for (const run of runs) assert.deepEqual(signature(run), signature(runs[0]));
const feasible = r => r.files <= 5000 && r.indexBytes <= 64 * 1024 ** 2;
assert.ok(runs.some(feasible));

function expected({ pages, posting }, p) {
  const full = pages.at(-1).bytes;
  const weighted = get => pages.reduce((total, page, i) =>
    total + (get(page) - (i ? get(pages[i - 1]) : 0)) * p ** i, 0);
  const sum = key => weighted(page => page[key]);
  const http = pages[0].httpMs?.map((_, i) => weighted(page => page.httpMs[i]))
    .sort((a, b) => a - b)[1];
  const bytes = sum("bytes"), rounds = sum("rounds");
  const estimate = full - posting + posting * sum("fraction");
  return { http, bytes, reads: sum("reads"), rounds, local: sum("ms"),
    fast: 5 * rounds + bytes / 12500, slow: 80 * rounds + bytes / 1250,
    error: Math.abs(estimate - bytes) };
}

function summarize(run, k, p) {
  const queries = run.results.filter(q => q.limit === k).map(q => expected(q, p));
  const mean = key => queries.reduce((s, q) => s + q[key], 0) / queries.length;
  const stats = key => {
    const sorted = queries.map(q => q[key]).sort((a, b) => a - b);
    return [mean(key), (sorted[5] + sorted[6]) / 2, sorted[11]];
  };
  assert.equal(queries.length, 12);
  return { setting: run.setting, feasible: feasible(run), k, p, bytes: mean("bytes"),
    reads: mean("reads"), rounds: mean("rounds"), errorPct: 100 * mean("error") / mean("bytes"),
    ...(run.server && { http: stats("http") }), local: stats("local"), fast: stats("fast"), slow: stats("slow") };
}

function table(rows) {
  console.log(Object.keys(rows[0]).join(","));
  for (const row of rows) console.log(Object.values(row).map(v =>
    typeof v === "number" ? +v.toFixed(3) : v).join(","));
}

if (process.argv[3] === "build") {
  table(runs.map(({ setting, chosen, files, indexBytes, manifestBytes, buildMs, rssKiB, server }) =>
    ({ setting, chosen, files, indexBytes, manifestBytes, buildMs, rssKiB, ...server })));
} else {
  const rows = [];
  for (const k of [20, 50]) for (const p of [0, 0.5, 1]) {
    const group = runs.map(run => summarize(run, k, p));
    const best = value => Math.min(...group.filter(r => r.feasible).map(value));
    for (const { http, local, fast, slow, ...row } of group) {
      row.bytesRatio = row.bytes / best(r => r.bytes);
      row.readsRatio = row.reads / best(r => r.reads);
      for (const [key, values] of Object.entries({ local, fast, slow, ...(http && { http }) })) {
        [row[key + "Mean"], row[key + "Median"], row[key + "P95"]] = values;
        row[key + "Ratio"] = values[0] / best(r => r[key][0]);
      }
      rows.push(row);
    }
  }
  table(rows);
}
