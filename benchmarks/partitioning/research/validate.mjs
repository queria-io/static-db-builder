import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluate } from "./compare.mjs";

const root = process.argv[2];
console.log("dataset,selected,firstAuto,firstSelected,maxBytesRatio,maxReadsRatio,maxRoundsRatio,worstBytesTermLimitPage,withinGuard,terms,gets");
for (const name of ["postal", "airports", "control", "prose"]) {
  const dir = join(root, name);
  const train = JSON.parse(readFileSync(join(dir, "auto.json")));
  const terms = new Set(train.results.map(q => q.term));
  function run(setting) {
    const file = join(root, name + (name === "prose" ? ".txt" : ".csv"));
    const output = execFileSync(process.execPath,
      [join(import.meta.dirname, "../measure.mjs"), setting, name, file, "validate"],
      { encoding: "utf8", timeout: 600000, maxBuffer: 16 * 1024 * 1024 });
    const data = JSON.parse(output.trimEnd().split("\n").at(-1));
    assert.equal(data.sha256, train.sha256);
    assert.ok(data.results.every(q => !terms.has(q.term)));
    assert.equal(data.results.length, 24);
    return data;
  }
  const base = run("auto");
  const selected = name === "prose" ? base : run("dedicated");
  const { first, bytes, reads, rounds, worst } = evaluate(selected, base);
  const gets = base.server.requests + (selected === base ? 0 : selected.server.requests);
  console.log([name, selected.setting, ...[evaluate(base, base).first, first, bytes, reads, rounds]
    .map(v => v.toFixed(4)), worst, Math.max(bytes, reads, rounds) <= 1.1,
    base.results.slice(0, 12).map(q => q.term).join(" "), gets].join(","));
}
