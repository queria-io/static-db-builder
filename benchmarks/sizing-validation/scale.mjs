import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { DuckDBInstance } from "@duckdb/node-api";
import { digest } from "../partitioning/datasets.mjs";
import { workspace, buildLibrary } from "../partitioning/library.mjs";
import { queries, first, details } from "./common.mjs";

const [, , size, output, limit = "20000"] = process.argv;
const maxFiles = Number(limit);
assert.ok([20000, 2000].includes(maxFiles));
const n = Number(size);
assert.ok([100000, 1000000].includes(n));
const engine = await DuckDBInstance.create(":memory:");
const db = await engine.connect();
const file = join(import.meta.dirname, "../partitioning/data/dewiki-titles.tsv");
const result = await db.runAndReadAll(`select replace(page_title, '_', ' ')
  from read_csv(?, delim='\\t', header=true, quote='', escape='', all_varchar=true)
  qualify row_number() over (order by md5(page_title), page_title) <= ${n} order by page_title`, [file]);
const rows = result.getRows().map(([title]) => ({ title }));
db.closeSync();
engine.closeSync();
assert.equal(rows.length, n);
const sample = queries(rows, 10);
const report = { n, node: process.version, sha256: digest(rows), queries: digest(sample), maxFiles };
for (const [key, excess] of [["auto"], ["candidate", 1]]) {
  const work = await workspace(rows);
  try {
    const build = await buildLibrary(work, "auto", excess, { maxFiles: report.maxFiles, timeout: 600000 });
    const reads = [];
    for (const q of sample) {
      const { bytes, gets, dictionary } = await first(build.search, q, p => readFile(join(build.dir, "public", p)));
      reads.push({ mix: q.mix, index: q.index, bytes, gets, dictionary });
    }
    console.error(size, key, details(build));
    report[key] = { ...details(build), reads };
  } finally {
    await work.close();
  }
}
await writeFile(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
