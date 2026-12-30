// Recompute both frozen decisions from the committed observations alone.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fit, reopen } from "./benefit.mjs";
import { choose } from "../guard.mjs";

const dir = process.argv[2] ?? join(import.meta.dirname, "results");
const mixes = ["typing", "lookup"];
const protocols = ["h1", "h2"];
const sum = a => a.reduce((s, v) => s + v, 0);
const fmt = x => x.toFixed(4);
const ratios = a => a.map(fmt).join("/");
const quantile = (a, p) => a.toSorted((x, y) => x - y)[Math.ceil(a.length * p) - 1];
function positive(a, n) {
  assert.equal(a.length, n);
  assert.ok(a.every(x => Number.isSafeInteger(x) && x > 0));
}
function checkReads(x, n) {
  positive(x.bodies, n);
  assert.equal(x.bytes, sum(x.bodies));
  positive([x.gets, x.h1, x.h2], 3);
}
function triggers(name, rows, rule) {
  const draws = rows.filter(x => x[rule]);
  const texts = new Set(draws.map(x => x.hash)).size;
  const totals = protocols.map(p => {
    const pairs = draws.flatMap(x => x[p]);
    return [0, 1].map(i => sum(pairs.map(pair => pair[i])));
  });
  const gain = texts >= 20 && totals.every(([hard, complete]) => complete < hard);
  const times = draws.length ? ratios(totals.map(([hard, complete]) => complete / hard)) : "n/a";
  console.log(name, rule, "targeted draws/texts", draws.length, texts, "complete/hard H1,H2", times);
  return gain;
}

const wins = [], failures = [], targeted = [];
let fallback = 0, spanish;
for (const name of ["jp", "books", "airports", "es", "tight"]) {
  const r = JSON.parse(await readFile(join(dir, name + ".json"), "utf8"));
  assert.equal(r.name, name);
  assert.equal(r.maxFiles, name === "tight" ? 2000 : 95000);
  for (const hash of [r.sha256, r.queries]) assert.match(hash, /^[a-f0-9]{64}$/);
  if (name === "es") spanish = [r.sha256, r.queries];
  if (name === "tight") assert.deepEqual([r.sha256, r.queries], spanish);
  assert.deepEqual(fit(r.pairs), r.model);
  for (const row of r.triggers) assert.equal(row.expected, reopen(r.model[row.key]));
  assert.deepEqual(r.targeted.map(({ h1, h2, ...entry }) => entry), r.triggers.slice(0, 25));
  const { auto, expected } = r;
  for (const v of [auto, expected]) {
    positive([v.files, v.indexBytes, v.buildMs], 3);
    assert.ok(v.buildMs <= 600000);
    for (const mix of mixes) checkReads(v.calibration[mix], 60);
    for (const p of protocols) positive(v[p], 100);
  }
  assert.equal(r.selected, choose(auto, expected, r.maxFiles) ? "expected" : "auto");
  const pick = r[r.selected];
  fallback += pick === auto;
  if (pick.files > r.maxFiles || pick.indexBytes > 2.5 * auto.indexBytes) failures.push(name + " size");
  console.log(name, r.selected, "files", auto.files, expected.files, "index ratio", fmt(expected.indexBytes / auto.indexBytes),
    "build ms", auto.buildMs, expected.buildMs);
  let win = name !== "tight", minTriggers = 0, maxTriggers = 0;
  for (const [i, mix] of mixes.entries()) {
    const base = auto.evaluation[mix], raw = expected.evaluation[mix];
    const hard = r.hard.evaluation[mix], wave = r.wave.evaluation[mix];
    const variants = [r.trips.evaluation[mix], hard, wave, raw];
    for (const x of [base, ...variants]) checkReads(x, 300);
    assert.equal(hard.extra, 0);
    for (const x of [wave, raw]) {
      assert.equal(x.partial, hard.partial);
      assert.ok(Number.isInteger(x.extra) && x.extra >= 0 && x.extra <= x.partial && x.partial <= 300);
      if (!x.extra) assert.deepEqual(x.bodies, hard.bodies);
    }
    for (const [rule, counts] of [["expected", raw], ["wave", wave]]) {
      const indices = new Set(r.triggers.filter(t => t.mix === mix && t[rule]).map(t => t.index));
      assert.equal(indices.size, counts.extra);
      counts.bodies.forEach((b, j) => {
        if (!indices.has(j)) assert.equal(b, hard.bodies[j]);
      });
    }
    minTriggers += Math.max(raw.extra, wave.extra);
    maxTriggers += raw.extra + wave.extra;
    const selected = pick.evaluation[mix].bytes / base.bytes;
    if (selected > 1) failures.push(name + " " + mix + " bytes");
    if (selected > 0.90) win = false;
    const loss = raw.bodies.map((b, j) => b / base.bodies[j]);
    console.log(" ", mix, "bytes #138/hard/wave/raw", ratios(variants.map(x => x.bytes / base.bytes)),
      "selected", fmt(selected), "raw >10%/max", loss.filter(x => x > 1.1).length, fmt(Math.max(...loss)),
      "partial/wave/raw", raw.partial, wave.extra, raw.extra);
    for (const p of protocols) {
      // Each of the two passes stores 25 typing draws followed by 25 lookup draws.
      const select = v => v[p].filter((_, j) => Math.floor((j % 50) / 25) === i);
      const a = select(auto), b = select(expected);
      const tail = [0.5, 0.95].map(q => quantile(b, q) / quantile(a, q));
      if (pick === expected && tail.some(x => x > 1.05)) failures.push([name, mix, p].join(" "));
      console.log("   ", p, "raw mean/p50/p95", ratios([sum(b) / sum(a), ...tail]),
        "slower >10%", b.filter((t, j) => t > 1.1 * a[j]).length);
    }
  }
  if (win) wins.push(name);
  assert.ok(r.targeted.length >= Math.min(25, minTriggers) && r.targeted.length <= Math.min(25, maxTriggers));
  for (const t of r.targeted) {
    assert.ok(t.expected || t.wave);
    assert.ok(typeof t.hash === "string" && t.hash.length > 0);
    for (const p of protocols) {
      assert.equal(t[p].length, 2);
      for (const pair of t[p]) positive(pair, 2);
    }
  }
  targeted.push(...r.targeted);
  for (const rule of ["expected", "wave"]) triggers(name, r.targeted, rule);
}
const benefit = triggers("pooled", targeted, "expected");
triggers("pooled", targeted, "wave");
console.log({ wins, fallback, failures, advance: wins.length >= 2 && !failures.length, benefit });
