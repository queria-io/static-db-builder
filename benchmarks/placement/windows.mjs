// Exclusive endpoints for exactly m files. h is the fixed cost in row units.
// Only the first page uses the window sequence assumed here. See windows.md.
export function windowCuts(n, m, h) {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(m) || m < 0 || m > n ||
      (!m && n) || !Number.isFinite(h) || h < 0) throw Error("Invalid list, file count or cost");
  if (!n) return [];

  function feasible(ratio) {
    const cuts = [];
    let a = 0;
    for (let width = 1; cuts.length < m; width = Math.min(32, width * 2)) {
      const count = Math.min(width, m - cuts.length);
      const j = cuts.length + count;
      const stop = Math.max(2, a + 1);
      const limit = Math.floor(ratio * (h + stop) - j * h);
      const b = Math.min(limit, n - (m - j));
      if (b < a + count) return;
      // The entire window arrives together. Interior cuts only break ties.
      for (let i = 1; i <= count; i++) cuts.push(a + Math.floor((b - a) * i / count));
      a = b;
    }
    if (a === n) return cuts;
  }

  let lo = 1, hi = n;
  let best = feasible(hi);
  for (let step = 0; step < 60; step++) {
    const mid = (lo + hi) / 2;
    if (mid === lo || mid === hi) break;
    const cuts = feasible(mid);
    if (cuts) {
      best = cuts;
      hi = mid;
    } else lo = mid;
  }
  return best;
}
