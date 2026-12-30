import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const dir = process.argv[2] ?? join(import.meta.dirname, "results");
const load = async file => JSON.parse(await readFile(join(dir, file + ".json")));
const mixes = ["typing", "lookup"];
let wins = 0, incremental = 0, safe = true;
for (const name of ["postal", "jawiki", "geonames", "gutenberg"]) {
  const local = await load(name);
  const http = await load(name + "-http");
  const strip = ({ transport, reports, ...data }) => ({
    ...data, reports: reports.map(({ buildMs, peakMB, ...r }) => r),
  });
  assert.equal(http.transport, "http");
  assert.equal(local.transport, "local");
  assert.deepEqual(strip(local), strip(http));
  const { reports } = local;
  assert.deepEqual(reports.map(r => r.mode), ["auto", "32", "82", "df", "uniform", "weighted"]);
  const [auto, , , df, , weighted] = reports;
  const ratio = (r, base, m, page = "first") => r[m][page].bytes / base[m][page].bytes;
  const pct = x => (100 * (x - 1)).toFixed(2);
  for (const r of reports) {
    assert.ok(r.feasible);
    console.log(name, r.mode, r.files,
      ...["first", "full"].flatMap(p => mixes.map(m => pct(ratio(r, auto, m, p)))),
      pct(Math.max(...mixes.map(m => r[m].worst))), Math.max(...mixes.map(m => r[m].moreReads)));
  }
  wins += mixes.every(m => ratio(weighted, auto, m) <= 0.95);
  incremental += mixes.every(m => ratio(weighted, df, m) <= 0.98);
  safe &&= mixes.every(m => weighted[m].worst <= 1.10 && weighted[m].moreReads === 0 &&
    ["first", "full"].every(p => ratio(weighted, auto, m, p) <= 1.02));
}
console.log({ wins, incremental, safe, advance: safe && wins >= 2 && incremental >= 2 });
