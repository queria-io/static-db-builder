// Costs in row equivalents: h = fixed bytes per file / bytes per row.
// A guard limits each possible stop relative to fixed batches, optionally
// with a different overhead (e.g. including the cost of a serial GET).
export function plan(n, batch, h, guards = [], windows = false) {
  if (!Number.isSafeInteger(n) || n < 0 || !Number.isSafeInteger(batch) || batch < 1 ||
      !Number.isFinite(h) || h < 0) throw Error("Invalid list or cost");
  if (windows && guards.length) throw Error("Guards assume sequential reads");
  if (!n) return [];
  const m = Math.ceil(n / batch);
  if (m === 1) return [n];

  function feasible(ratio) {
    const cuts = [];
    let a = 0;
    for (let width = 1; cuts.length < m; width = windows ? Math.min(32, width * 2) : 1) {
      const count = Math.min(width, m - cuts.length);
      const j = cuts.length + count;
      const stop = Math.max(2, a + 1);
      let end = n - (m - j);
      if (end >= stop) {
        end = Math.min(end, Math.floor(ratio * (h + stop) - j * h));
        const reads = Math.ceil(stop / batch);
        for (const { overhead, factor } of guards) {
          const baseline = reads * overhead + Math.min(n, reads * batch);
          end = Math.min(end, Math.floor(factor * baseline - j * overhead));
        }
        // A singleton first file contains no possible stop.
        if (!a) end = Math.max(1, end);
      }
      if (end < a + count) return;
      for (let i = 1; i <= count; i++) cuts.push(a + Math.floor((end - a) * i / count));
      a = end;
    }
    if (a === n) return cuts;
  }

  let lo = 1, hi = m + n;
  let best = feasible(hi);
  if (!best) throw Error("Infeasible guards");
  for (let step = 0; step < 60; step++) {
    const mid = (lo + hi) / 2;
    if (mid === lo || mid === hi) break;
    const candidate = feasible(mid);
    if (candidate) {
      hi = mid;
      best = candidate;
    } else lo = mid;
  }
  return best;
}
