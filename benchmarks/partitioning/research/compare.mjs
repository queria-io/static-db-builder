import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// A scenario is one observed query, page size and last page visited.
// Bound arbitrary mixtures of those scenarios without guessing frequencies.
export function evaluate(candidate, reference) {
  assert.equal(candidate.sha256, reference.sha256);
  assert.equal(candidate.results.length, reference.results.length);
  let bytes = 0, reads = 0, rounds = 0, first = 0, worst;
  for (const [i, q] of candidate.results.entries()) {
    const ref = reference.results[i];
    assert.deepEqual([q.term, q.limit, q.matches, q.pages.length],
      [ref.term, ref.limit, ref.matches, ref.pages.length]);
    first += q.pages[0].bytes;
    for (const [j, page] of q.pages.entries()) {
      const base = ref.pages[j];
      const ratio = page.bytes / base.bytes;
      if (ratio > bytes) {
        bytes = ratio;
        worst = [q.term, q.limit, j + 1].join("/");
      }
      reads = Math.max(reads, page.reads / base.reads);
      rounds = Math.max(rounds, page.rounds / base.rounds);
    }
  }
  return { setting: candidate.setting, first: first / candidate.results.length,
    bytes, reads, rounds, worst };
}

// Minimize mean first-page payload under pointwise constraints. The
// reference is eligible, so a tie or no strict improvement keeps it.
export function recommend(runs, reference, factor) {
  const eligible = run => run.files <= 5000 && run.indexBytes <= 64 * 1024 ** 2;
  assert.ok(eligible(reference) && factor >= 1);
  const baseline = evaluate(reference, reference);
  return runs.filter(eligible).map(run => evaluate(run, reference))
    .filter(r => Math.max(r.bytes, r.reads, r.rounds) <= factor)
    .reduce((best, r) => r.first < best.first ? r : best, baseline);
}

if (import.meta.main) {
  console.log("dataset,setting,firstMeanBytes,maxBytesRatio,maxReadsRatio,maxRoundsRatio,worstBytesTermLimitPage");
  for (const dir of process.argv.slice(2)) {
    const runs = ["auto", "64", "variable", "minimax", "windows", "dedicated", "combined"].map(name =>
      JSON.parse(readFileSync(join(dir, name + ".json"))));
    const [ref] = runs;
    for (const i of [2, 5, 6]) console.error(ref.dataset, runs[i].setting, breakdown(ref, runs[i], 20));
    for (const run of runs) {
      const { first, bytes, reads, rounds, worst } = evaluate(run, ref);
      console.log([ref.dataset, run.setting, ...[first, bytes, reads, rounds].map(v => v.toFixed(4)), worst].join(","));
    }
    console.error(ref.dataset, recommend(runs, ref, 1.1).setting, runs[3].fit,
      runs[3].results.slice(0, 12).map(r => r.term).join(" "));
  }
}

// Isolate the lists that become eligible for dedicated chunks at a
// lower threshold. This describes where a change occurs, not its cause.
export function breakdown(base, alternative, limit) {
  const groups = new Map();
  for (const [i, q] of base.results.entries()) {
    if (q.limit !== limit) continue;
    const other = alternative.results[i];
    assert.equal(q.term, other.term);
    const key = q.df <= 32 ? "short" : q.df <= base.chosen ? "middle" : "long";
    const row = groups.get(key) ?? { terms: [], totalSaved: 0, postingSaved: 0 };
    row.terms.push(q.term);
    const saved = q.pages[0].bytes - other.pages[0].bytes;
    row.totalSaved += saved;
    const metadata = query => query.pages.at(-1).bytes - query.posting;
    row.postingSaved += saved - metadata(q) + metadata(other);
    groups.set(key, row);
  }
  return groups;
}
