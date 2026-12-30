import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { workspace, buildLibrary } from "../partitioning/library.mjs";
import { datasets, digest } from "../partitioning/datasets.mjs";
import { queries, first, details } from "./common.mjs";
import { transport } from "./transport.mjs";

const [, , name, output] = process.argv;
const rows = await datasets.holdout[name]();
const sample = queries(rows, 25);
const work = await workspace(rows);
const old = JSON.parse(await readFile(join(import.meta.dirname, "../partitioning/results/sizing", name + ".json")));
const report = { name, node: process.version, rows: rows.length, sha256: digest(rows), queries: digest(sample) };
report.sameRows = report.sha256 === old.sha256;
const zlib = process.getBuiltinModule("node:zlib");
const decode = zlib.zstdDecompressSync;
let us = 0, calls = 0;
zlib.zstdDecompressSync = function (...args) {
  const start = performance.now();
  try { return decode.apply(this, args); }
  finally { us += (performance.now() - start) * 1000; calls++; }
};
try {
  const builds = {};
  for (const [key, excess] of [["auto"], ["candidate", 1]]) {
    builds[key] = await buildLibrary(work, "auto", excess, { timeout: 600000 });
    report[key] = { ...details(builds[key]), h1: [], h2: [] };
    console.error(name, key, report[key].files, report.sameRows);
  }
  for (const protocol of ["h1", "h2"]) {
    const link = await transport(protocol);
    try {
      const run = async (key, q) => {
        const { dir, search } = builds[key];
        calls = us = 0;
        const { ms, bytes, gets, dictionary } = await first(search, q, p => link.read(join(dir, "public", p)));
        return [Math.round(ms * 1000), bytes, gets, dictionary, Math.round(us), calls];
      };
      const manifest = join(builds.auto.dir, "public/sdb/manifest.json");
      await Promise.all(Array.from({ length: 6 }, () => link.read(manifest)));
      for (const key of Object.keys(builds)) await run(key, sample[0]);
      for (const trial of [0, 1]) {
        for (const q of sample) {
          for (const key of trial ? ["candidate", "auto"] : ["auto", "candidate"])
            report[key][protocol].push(await run(key, q));
        }
        console.error(name, protocol, trial, "done");
      }
    } finally {
      link.close();
    }
  }
  assert.ok(report.auto.h1.some(row => row[5] > 0));
  await writeFile(output, JSON.stringify(report) + "\n", { flag: "wx" });
} finally {
  zlib.zstdDecompressSync = decode;
  await work.close();
}
