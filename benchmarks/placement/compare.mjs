import assert from "node:assert/strict";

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
