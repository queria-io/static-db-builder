// Run with the #138 capped.mjs preload. Inspect the maximum first-page byte ratio
// without saving any original artwork fields or queries.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { datasets, digest } from "../../.sdb/v138/benchmarks/partitioning/datasets.mjs";
import { workspace, buildLibrary } from "../../.sdb/v138/benchmarks/partitioning/library.mjs";
import { hash } from "../../dist/plugins/engine/parquet/planner/layout.js";
import { termsOf } from "../../dist/plugins/engine/parquet/terms.js";
import { queries, first, details } from "./common.mjs";

const rows = await datasets.unseen.nga();
const sample = queries(rows, 300);
const texts = rows.map(row => row.title.normalize("NFKC").toLowerCase());
const work = await workspace(rows);
const variants = {};
const traces = {};
try {
  for (const [setting, modes] of [
    [undefined, [["auto"]]],
    [1, [["shared"], ["sharedSix", 6]]],
    [{ excess: 1, trip: 100000 }, [["trips", 6], ["tripsUncapped"]]],
  ]) {
    const build = await buildLibrary(work, "auto", setting, { timeout: 600000 });
    const { chosen, buckets, files } = details(build);
    for (const [mode, cap] of modes) {
      globalThis.sdbCap = cap;
      const reads = traces[mode] = [];
      for (const q of sample) {
        const dictionary = [], postings = [];
        const { bytes, gets, dictionary: dictionaryBytes } = await first(build.search, q, async path => {
          const data = await readFile(join(build.dir, "public", path));
          if (path.includes("/terms/")) dictionary.push(Number(path.split("/").at(-1).split(".")[0]));
          if (path.includes("/rare/")) postings.push(data.length);
          return data;
        });
        if (cap) assert.ok(dictionary.length <= cap);
        const postingBytes = postings.reduce((sum, value) => sum + value, 0);
        reads.push({ bytes, gets, manifest: bytes - dictionaryBytes - postingBytes,
          dictionaryBytes, dictionary: dictionary.sort((a, b) => a - b), postingBytes, postingFiles: postings.length });
      }
      const byMix = {};
      for (const mix of ["typing", "lookup"]) {
        const at = sample.flatMap((q, i) => q.mix === mix ? [i] : []);
        const ratios = at.map(i => reads[i].bytes / traces.auto[i].bytes);
        byMix[mix] = { searches: at.length, first: at.reduce((sum, i) => sum + reads[i].bytes, 0),
          worst: Math.max(...ratios), over10: ratios.filter(v => v > 1.1).length };
      }
      variants[mode] = { chosen, buckets, files, byMix };
      console.error(mode, byMix.lookup);
    }
  }
} finally {
  delete globalThis.sdbCap;
  await work.close();
}

const ratio = traces.trips.map((r, i) => r.bytes / traces.auto[i].bytes);
const at = ratio.indexOf(Math.max(...ratio));
const { text, mix, index, ids } = sample[at];
const terms = termsOf(text, 2);
const df = terms.map(term => texts.filter(t => t.includes(term)).length);
const worst = { mix, index, returned: ids.length, distinctPairs: terms.length, ratio: ratio[at], layouts: {} };
for (const [mode, reads] of Object.entries(traces)) {
  const read = reads[at];
  const count = Object.entries(variants[mode].buckets).find(([name]) => name.endsWith(".terms"))[1];
  const observed = terms.flatMap((term, i) => read.dictionary.includes(hash(term, count)) ? [df[i]] : []);
  assert.ok(observed.length);
  worst.layouts[mode] = { ...read, observedPairs: observed.length, minDf: Math.min(...observed) };
}
console.error(worst);
const report = { node: process.version, rows: rows.length, sha256: digest(rows), queries: digest(sample), variants, worst };
await writeFile(process.argv[2] ?? join(import.meta.dirname, "results138/nga.json"),
  JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
