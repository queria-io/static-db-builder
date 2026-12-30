import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const dir = process.argv[2] ?? join(import.meta.dirname, "results138");
const load = async name => JSON.parse(await readFile(join(dir, name + ".json")));
const keys = ["auto", "candidate", "trips"];
const mixes = ["typing", "lookup"];
const mean = a => a.reduce((sum, x) => sum + x, 0) / a.length;
const pct = (a, p) => a.toSorted((x, y) => x - y)[Math.ceil(a.length * p) - 1];
const show = x => x.toFixed(3);
const gate = { candidate: { scale: [], http: [] }, trips: { scale: [], http: [] } };

for (const n of [100000, 1000000]) {
  const normal = await load(n + "-20000");
  for (const limit of [20000, 2000]) {
    const r = await load(n + "-" + limit);
    assert.equal(r.maxFiles, limit);
    assert.equal(r.n, n);
    assert.equal(r.sha256, normal.sha256);
    assert.equal(r.queries, normal.queries);
    for (const k of keys) {
      const v = r[k];
      const bytes = mixes.map(m => {
        const reads = v.reads.filter(x => x.mix === m);
        assert.equal(reads.length, 10);
        return mean(reads.map(x => x.bytes));
      });
      const ratios = bytes.map((b, i) => b / mean(r.auto.reads.filter(x => x.mix === mixes[i]).map(x => x.bytes)));
      if (k !== "auto" && (Math.max(r.auto.files, v.files) > limit ||
          v.indexBytes > 2.5 * r.auto.indexBytes || ratios.some(x => x > 1))) gate[k].scale.push([n, limit]);
      console.log(n, limit, k, v.chosen, v.files, v.indexBytes, ...bytes, ...ratios.map(show));
    }
  }
}
const nga = await load("nga");
const replay = await load("nga-http");
for (const [i, key] of replay.order.entries()) {
  const trace = nga.worst.layouts[key];
  const times = ["h1", "h2"].map(p => {
    const rows = replay[p][i];
    assert.equal(rows.length, 4);
    assert.ok(rows.every(row => row.gets === trace.gets));
    return mean(rows.map(row => row.us)) / 1000;
  });
  console.log("NGA", key, trace.bytes, trace.minDf, ...times.map(show));
}

console.log("name mix protocol layout body-ratio gets mean-ms p50-ms p95-ms mean-ratio p50-ratio p95-ratio decode-us over10-bytes over10-time");
for (const name of ["addresses", "zhwiki", "dewiki", "pypi", "tate"]) {
  const r = await load(name);
  const prior = JSON.parse(await readFile(join(import.meta.dirname, "results", name + ".json")));
  assert.ok(r.sameRows);
  assert.equal(r.sha256, prior.sha256);
  assert.equal(r.queries, prior.queries);
  for (const k of keys) {
    const ref = r[k].h1.slice(0, 50).map(row => row.slice(1, 4));
    for (const p of ["h1", "h2"]) {
      assert.equal(r[k][p].length, 100);
      r[k][p].forEach((row, i) => assert.deepEqual(row.slice(1, 4), ref[i % 50]));
    }
  }
  for (const [idx, mix] of mixes.entries()) {
    for (const p of ["h1", "h2"]) {
      const values = (k, col) => r[k][p].flatMap((row, i) => Math.floor(i % 50 / 25) === idx ? [row[col]] : []);
      const metrics = k => {
        const times = values(k, 0);
        return [mean(times), pct(times, 0.5), pct(times, 0.95)];
      };
      const base = metrics("auto");
      for (const k of keys) {
        const bytes = mean(values(k, 1)) / mean(values("auto", 1));
        const ms = metrics(k);
        const ratios = ms.map((x, i) => x / base[i]);
        const losses = col => values(k, col).filter((x, i) => x > 1.1 * values("auto", col)[i]).length;
        if (k !== "auto" && (bytes > 1 || ratios[1] > 1.05 || ratios[2] > 1.05))
          gate[k].http.push([name, mix, p]);
        console.log(name, mix, p, k, show(bytes), mean(values(k, 2)), ...ms.map(x => show(x / 1000)),
          ...ratios.map(show), show(mean(values(k, 4))), losses(1) / 2, losses(0));
      }
    }
  }
}
console.log(JSON.stringify(gate));

console.log("Exploratory: 300 draws per mix. Size or name, mix, ratios, over10 vs auto");
for (const limit of [20000, 2000]) {
  const r = await load("full-" + limit);
  const original = await load("1000000-" + limit);
  assert.equal(r.sha256, original.sha256);
  assert.equal(r.maxFiles, limit);
  const modes = [...keys, "uncapped"];
  for (const mix of mixes) {
    const reads = modes.map(k => r[k].reads.filter(row => row.mix === mix));
    for (const rows of reads) {
      assert.equal(rows.length, 300);
      rows.forEach((row, i) => assert.equal(row.index, i));
    }
    const totals = reads.map(rows => mean(rows.map(q => q.bytes)));
    const over = reads.map(rows => rows.filter((q, i) => q.bytes > 1.1 * reads[0][i].bytes).length);
    console.log(limit, mix, ...totals.map(v => show(v / totals[0])), ...over);
    console.log("cap vs uncapped", ...["bytes", "dictionary", "gets"].map(field =>
      show(mean(reads[2].map((q, i) => q[field] - reads[3][i][field])))));
  }
}
for (const name of ["addresses", "zhwiki", "dewiki", "pypi", "tate"]) {
  const r = await load(name + "-all");
  const timing = await load(name);
  assert.equal(r.sha256, timing.sha256);
  for (const mix of mixes) {
    console.log(name, mix, ...keys.map(k => show(r[k][mix].bytes / r.auto[mix].bytes)),
      ...keys.map(k => r[k][mix].over10));
  }
}
