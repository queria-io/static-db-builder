import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const load = async name => JSON.parse(await readFile(join(process.argv[2] || join(import.meta.dirname, "results"), name + ".json")));
const avg = a => a.reduce((s, x) => s + x, 0) / a.length;
const pct = (a, p) => a.toSorted((x, y) => x - y)[Math.ceil(a.length * p) - 1] / 1000;
const f = n => n.toFixed(3);
const mixes = ["typing", "lookup"];
const pair = (a, b) => f(a) + "→" + f(b);
const names = ["addresses", "zhwiki", "dewiki", "tate", "pypi"];
let scale = true, network = true;
console.log("Scale: size, mix, files, mean first bytes, ratio");
for (const n of [100000, 1000000]) {
  const { auto: a, candidate: b, maxFiles } = await load(n);
  for (const mix of mixes) {
    const mean = r => {
      const reads = r.reads.filter(q => q.mix === mix);
      assert.equal(reads.length, 10);
      return avg(reads.map(q => q.bytes));
    };
    const ratio = mean(b) / mean(a);
    scale &&= Math.max(a.files, b.files) <= maxFiles && b.indexBytes <= 2.5 * a.indexBytes && ratio <= 1;
    console.log(n, mix, a.files, b.files, pair(mean(a), mean(b)), f(ratio));
  }
}
console.log("HTTP: dataset, mix, protocol, bytes ratio, GETs, over10/25, decode us, p50 ms, p95 ms, p50 ratio, p95 ratio, pass");
for (const name of names) {
  const r = await load(name);
  assert.ok(r.sameRows, "Input drift: " + name);
  for (const k of ["auto", "candidate"]) {
    const ref = r[k].h1.slice(0, 50).map(row => row.slice(1, 4));
    for (const p of ["h1", "h2"]) {
      assert.equal(r[k][p].length, 100);
      for (let i = 0; i < 100; i++) assert.deepEqual(r[k][p][i].slice(1, 4), ref[i % 50]);
    }
  }
  for (const [idx, mix] of mixes.entries()) {
    for (const protocol of ["h1", "h2"]) {
      const values = (key, column) => r[key][protocol].flatMap((v, i) =>
        Math.floor(i % 50 / 25) === idx ? [v[column]] : []);
      const a = col => values("auto", col);
      const b = col => values("candidate", col);
      const ratio = avg(b(1)) / avg(a(1));
      const over = b(1).slice(0, 25).filter((v, i) => v > 1.1 * a(1)[i]).length;
      const q = [0.5, 0.95];
      const ratios = q.map(p => pct(b(0), p) / pct(a(0), p));
      const pass = ratio <= 1 && ratios.every(x => x <= 1.05);
      network &&= pass;
      console.log(name, mix, protocol, f(ratio), pair(avg(a(2)), avg(b(2))), over,
        pair(avg(a(4)), avg(b(4))), ...q.map(p => pair(pct(a(0), p), pct(b(0), p))), ...ratios.map(f), pass);
    }
  }
}
console.log({ scale, network });

const tight = await load("tight");
const large = await load(1000000);
assert.equal(tight.sha256, large.sha256);
assert.equal(tight.queries, large.queries);
assert.equal(tight.maxFiles, 2000);
console.log("Exploratory stress: mix, mean first bytes, ratio");
for (const mix of mixes) {
  const mean = r => avg(r.reads.filter(q => q.mix === mix).map(q => q.bytes));
  console.log(mix, pair(mean(tight.auto), mean(tight.candidate)), f(mean(tight.candidate) / mean(tight.auto)));
}
for (const name of ["pypi", "dewiki"]) {
  const r = await load(name + "-terms");
  assert.equal(r.sha256, (await load(name)).sha256);
  for (const mode of ["auto", "candidate", "stockTerms"]) {
    const { bytes, gets, over10 } = r[mode].lookup;
    console.log(name, mode, bytes, gets, over10);
  }
}
