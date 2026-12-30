import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { choose } from "./guard.mjs";

const dir = process.argv[2] || join(import.meta.dirname, "results");
const names = ["addresses", "zhwiki", "dewiki", "tate", "pypi", "nga",
  "100000-20000", "100000-2000", "1000000-20000", "1000000-2000"];
const f = v => v.toFixed(3);
const sum = a => a.reduce((x, y) => x + y, 0);
const quantile = (a, q) => a.toSorted((x, y) => x - y)[Math.ceil(q * a.length) - 1];
let wins = 0, fallback = 0;
const failures = [];
for (const name of names) {
  const r = JSON.parse(await readFile(join(dir, name + ".json")));
  assert.equal(r.name, name);
  assert.equal(r.h2Width, 32);
  const small = !name.includes("-");
  const prior = JSON.parse(await readFile(join(import.meta.dirname, "../sizing-validation/results138", name + ".json")));
  assert.ok(!r.bounded);
  if (name === "nga") {
    // The current NGA extract differs from the historical run.
    assert.equal(r.sha256, "c09d3cdb63b40233960a82181cba49f8757fe7b06d24e89245338189bfb8c23f");
    assert.equal(r.queries, "a3c7225484306361f1536ea6fec5aab09bc5e0cacd4aae09bbc41664ea06f5c4");
  } else {
    assert.equal(r.sha256, prior.sha256);
    const full = small ? name + "-all" : name.replace(/^1000000-/, "full-");
    if (full !== name) {
      const data = await readFile(join(import.meta.dirname, "../sizing-validation/results138", full + ".json"));
      assert.equal(r.queries, JSON.parse(data).queries);
    }
  }
  const chosen = choose(r.auto, r.joint, r.maxFiles) ? "joint" : "auto";
  assert.equal(r.selected, chosen);
  fallback += chosen === "auto";
  const pick = r[chosen];
  if (pick.files > r.maxFiles || pick.indexBytes > 2.5 * r.auto.indexBytes) failures.push(name + " size");
  console.log(name, chosen, "files", r.auto.files, r.joint.files, "build ms", r.auto.buildMs, r.joint.buildMs,
    "dictionary", ...[r.auto, r.trips, r.joint].map(v => Object.entries(v.buckets).find(([k]) => k.endsWith(".terms"))[1]));
  let win = small;
  for (const [i, mix] of ["typing", "lookup"].entries()) {
    const base = r.auto.evaluation[mix];
    const ratio = pick.evaluation[mix].bytes / base.bytes;
    if (ratio > 1) failures.push(name + " " + mix + " bytes");
    if (ratio > 0.90) win = false;
    const stats = ["trips", "uncapped", "joint"].map(key => {
      const x = r[key].evaluation[mix];
      assert.equal(x.bodies.length, 300);
      assert.equal(sum(x.bodies), x.bytes);
      assert.equal(x.over10, x.bodies.filter((b, j) => b > 1.1 * base.bodies[j]).length);
      assert.equal(r[key].pages, r.auto.pages);
      return f(x.bytes / base.bytes);
    });
    const raw = r.joint.evaluation[mix];
    console.log(mix, ...stats, "selected", f(ratio), "partial/extra", raw.partial, raw.extra,
      "raw over10/max", raw.over10, f(raw.max), "GET", f(raw.gets / base.gets));
    if (!small) continue;
    for (const p of ["h1", "h2"]) {
      const select = v => v[p].filter((_, j) => Math.floor(j % 50 / 25) === i);
      const a = select(r.auto), b = select(r.joint);
      assert.equal(a.length, 50);
      assert.equal(b.length, 50);
      const times = [0.5, 0.95].map(q => quantile(b, q) / quantile(a, q));
      if (chosen === "joint" && times.some(x => x > 1.05)) failures.push(name + " " + mix + " " + p);
      console.log(p, "raw mean/p50/p95", f(sum(b) / sum(a)), ...times.map(f), "slower10",
        b.filter((t, j) => t > 1.1 * a[j]).length);
    }
  }
  wins += win;
}
console.log({ wins, fallback, failures, advance: wins >= 2 && !failures.length });

for (const name of ["nga", "dewiki"]) {
  const read = async suffix => JSON.parse(await readFile(join(dir, name + suffix + ".json")));
  const [check, original] = await Promise.all([read("-ablation"), read("")]);
  assert.equal(check.queries, original.queries);
  assert.equal(check.sha256, original.sha256);
  for (const key of ["trips", "joint"]) {
    assert.deepEqual(check[key].buckets, original[key].buckets);
    for (const mix of ["typing", "lookup"]) {
      const pairs = check[key][mix];
      assert.equal(pairs.length, 300);
      const extra = pairs.filter(pair => pair[1][2]);
      const saved = extra.filter(([hard, adaptive]) => hard[0] > adaptive[0]);
      const bytes = sum(pairs.map(([hard, adaptive]) => adaptive[0] - hard[0]));
      console.log(name, key, mix, "extra", extra.length, "saved", saved.length, "byte change", bytes);
    }
    if (name === "nga") console.log("NGA lookup 229", key, check[key].lookup[229]);
  }
}

for (const name of ["addresses", "zhwiki"]) {
  const read = async suffix => JSON.parse(await readFile(join(dir, name + suffix + ".json")));
  const [bounded, original] = await Promise.all([read("-bounded"), read("")]);
  assert.equal(bounded.bounded, true);
  for (const key of ["sha256", "queries", "calibrationHash", "maxFiles", "h2Width"])
    assert.equal(bounded[key], original[key]);
  assert.equal(bounded.selected, choose(bounded.auto, bounded.joint, bounded.maxFiles) ? "joint" : "auto");
  for (const mix of ["typing", "lookup"]) {
    const data = bounded.joint.evaluation[mix];
    assert.deepEqual(bounded.auto.evaluation[mix].bodies, original.auto.evaluation[mix].bodies);
    assert.equal(sum(data.bodies), data.bytes);
    console.log(name, "bounded", bounded.selected, mix, bounded.joint.files,
      f(bounded.joint.indexBytes / bounded.auto.indexBytes), f(data.bytes / bounded.auto.evaluation[mix].bytes));
  }
}
