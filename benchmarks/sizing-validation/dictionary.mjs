// Exploratory only. Keep posting sizing on and turn off dictionary sizing.
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { datasets, digest } from "../partitioning/datasets.mjs";
import { workspace, buildLibrary } from "../partitioning/library.mjs";
import { queries, first, details } from "./common.mjs";

const [, , name, output] = process.argv;
const rows = await datasets.holdout[name]();
const sample = queries(rows, 300);
const report = { name, sha256: digest(rows), queries: digest(sample) };
let baseline;
for (const key of ["auto", "candidate", "stockTerms"]) {
  const work = await workspace(rows);
  try {
    process.env.SDB_STOCK_TERMS = key === "stockTerms" ? "1" : "0";
    const build = await buildLibrary(work, "auto", key === "auto" ? undefined : 1, { timeout: 600000 });
    const reads = [];
    for (const q of sample) {
      const data = await first(build.search, q, path => readFile(join(build.dir, "public", path)));
      reads.push(data);
    }
    baseline ??= reads;
    const record = report[key] = details(build);
    for (const mix of ["typing", "lookup"]) {
      const indexes = sample.flatMap((q, i) => q.mix === mix ? [i] : []);
      assert.equal(indexes.length, 300);
      const totals = Object.fromEntries(["bytes", "dictionary", "gets"].map(k =>
        [k, indexes.reduce((sum, i) => sum + reads[i][k], 0)]));
      const losses = indexes.filter(i => reads[i].bytes > 1.1 * baseline[i].bytes);
      record[mix] = { ...totals, over10: losses.length,
        dictionaryLargerOnLoss: losses.filter(i => reads[i].dictionary > baseline[i].dictionary).length,
        worst: Math.max(...indexes.map(i => reads[i].bytes / baseline[i].bytes)) };
    }
    console.error(name, key, record.lookup);
  } finally {
    await work.close();
  }
}
await writeFile(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
