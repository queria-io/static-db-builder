// Exploratory control: toggle only the second dictionary request on one index.
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { run } from "./reader.mjs";
import { datasets, digest } from "../../.sdb/v138/benchmarks/partitioning/datasets.mjs";
import { workspace, buildLibrary } from "../../.sdb/v138/benchmarks/partitioning/runner.mjs";
import { queries, first, details } from "../sizing-validation/common.mjs";

const [, , name, output] = process.argv;
assert.ok(process.execArgv.some(arg => arg.endsWith("reader.mjs")));
const rows = await (name === "nga" ? datasets.unseen.nga() : datasets.holdout[name]());
const draws = queries(rows, 300);
const work = await workspace(rows);
const report = { name, sha256: digest(rows), queries: digest(draws) };
try {
  for (const joint of [false, true]) {
    const built = await buildLibrary(work, "auto", { joint, excess: 1, trip: 100000 }, { timeout: 600000 });
    const record = report[joint ? "joint" : "trips"] = details(built);
    for (const mix of ["typing", "lookup"]) {
      const samples = [];
      for (const q of draws.filter(q => q.mix === mix)) {
        const pair = [];
        for (const adaptive of [false, true]) {
          const state = { cap: true, adaptive, partial: 0, extra: 0 };
          const { bytes, gets } = await run(state, () =>
            first(built.search, q, path => readFile(join(built.dir, "public", path))));
          pair.push([bytes, gets, state.extra]);
        }
        if (!pair[1][2]) assert.deepEqual(pair[0], pair[1]);
        samples.push(pair);
      }
      record[mix] = samples;
    }
  }
  await writeFile(output, JSON.stringify(report) + "\n", { flag: "wx" });
} finally {
  await work.close();
}
