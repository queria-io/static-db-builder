// Exploratory replay of the outlier identified by nga.mjs.
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { datasets, digest } from "../../.sdb/v138/benchmarks/partitioning/datasets.mjs";
import { queries, first } from "./common.mjs";
import { three, workspace, buildLibrary, layouts } from "./layouts.mjs";
import { transport } from "./transport.mjs";

assert.ok(three, "Preload the pinned capped.mjs");
const dir = process.argv[2] || join(import.meta.dirname, "results138");
const report = JSON.parse(await readFile(join(dir, "nga.json")));
const rows = await datasets.unseen.nga();
const sample = queries(rows, 300);
assert.equal(digest(rows), report.sha256);
assert.equal(digest(sample), report.queries);
const q = sample.find(v => v.index === report.worst.index && v.mix === report.worst.mix);
const work = await workspace(rows);
const results = {};
try {
  const builds = {};
  for (const [key, setting] of layouts)
    builds[key] = await buildLibrary(work, "auto", setting, { timeout: 600000 });
  const modes = [["auto"], ["candidate"], ["trips", 6], ["trips"]];
  for (const protocol of ["h1", "h2"]) {
    const link = await transport(protocol);
    try {
      const read = async ([key, cap]) => {
        const { dir, search } = builds[key];
        globalThis.sdbCap = cap;
        const stats = await first(search, q, path => link.read(join(dir, "public", path)));
        return { bytes: stats.bytes, gets: stats.gets, us: Math.round(stats.ms * 1000) };
      };
      const measures = results[protocol] = modes.map(() => []);
      for (const mode of modes) await read(mode);
      for (let trial = 0; trial < 4; trial++) {
        for (let i = 0; i < modes.length; i++) {
          const j = (i + trial) % modes.length;
          measures[j].push(await read(modes[j]));
        }
      }
    } finally {
      link.close();
    }
  }
} finally {
  await work.close();
}
await writeFile(join(dir, "nga-http.json"), JSON.stringify({
  order: ["auto", "shared", "trips", "tripsUncapped"], ...results,
}, null, 2) + "\n", { flag: "wx" });
