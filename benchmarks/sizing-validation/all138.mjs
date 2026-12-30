// Secondary local check: do the timing subsamples reflect the full 300 draws?
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { datasets, digest } from "../partitioning/datasets.mjs";
import { workspace, buildLibrary, layouts, selectReader, three } from "./layouts.mjs";
import { queries, first, details } from "./common.mjs";

assert.ok(three, "Preload the pinned capped.mjs");
const [, , name, output] = process.argv;
const rows = await datasets.holdout[name]();
const sample = queries(rows, 300);
const report = { name, sha256: digest(rows), queries: digest(sample) };
const work = await workspace(rows);
const traces = {};
try {
  for (const [key, setting] of layouts) {
    const build = await buildLibrary(work, "auto", setting, { timeout: 600000 });
    selectReader(key);
    const reads = traces[key] = [];
    for (const q of sample) {
      const read = await first(build.search, q, path => readFile(join(build.dir, "public", path)));
      reads.push(read);
    }
    report[key] = details(build);
    for (const mix of ["typing", "lookup"]) {
      const ix = sample.flatMap((q, i) => q.mix === mix ? [i] : []);
      assert.equal(ix.length, 300);
      const sum = field => ix.reduce((n, i) => n + reads[i][field], 0);
      const ratios = ix.map(i => reads[i].bytes / traces.auto[i].bytes);
      report[key][mix] = {
        bytes: sum("bytes"), dictionary: sum("dictionary"), gets: sum("gets"),
        over10: ratios.filter(x => x > 1.1).length, max: Math.max(...ratios),
      };
    }
    console.error(name, key, report[key].typing.bytes, report[key].lookup.bytes);
  }
} finally {
  await work.close();
}
await writeFile(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
