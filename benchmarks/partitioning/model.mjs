// Cost model for one ordered list of n candidates cut into files.
//
// `cuts` lists the start of every block, begins with 0 and increases. `size(a, b)` is the size in
// bytes of a file with candidates a to b - 1. T is the position at which a search can stop: that of
// the (K+1)th verified match, counted from 0, or n if there is none. A block that starts at a is
// needed exactly when a <= T.

const sum = (values) => values.reduce((a, b) => a + b, 0);

/** Position of the match that ends a page of k, or n when the list has to be read to its end. */
export const stopAt = (matches, k, n) => matches[k] ?? n;

export const blocks = (cuts, n) => n === 0 ? [] : cuts.map((start, i) => [start, cuts[i + 1] ?? n]);

export const linear = (header, row) => (a, b) => header + row * (b - a);

/** Bytes that a reader needs, one block after another, when it can stop at t. */
export const bytesAt = (cuts, n, size, t) =>
  sum(blocks(cuts, n).map(([a, b]) => (a <= t ? size(a, b) : 0)));

/** S(a) = Pr(T >= a) for a in 0..n-1, from positions with weights. */
export function survival(stops, n) {
  const total = sum(stops.map(([, weight]) => weight));
  const at = new Float64Array(n + 1);
  for (const [t, weight] of stops) at[Math.min(t, n)] += weight / total;
  for (let a = n - 1; a >= 0; a--) at[a] += at[a + 1];
  return at.subarray(0, n);
}

/** E[bytes] = sum of size(a_i, a_i+1) * Pr(T >= a_i). */
export const expected = (cuts, n, size, S) =>
  sum(blocks(cuts, n).map(([a, b]) => S[a] * size(a, b)));

/** Cuts with the least expected cost, by dynamic programming over `starts`. O(starts^2). */
export function optimal(n, size, S, { starts, perFile = 0 } = {}) {
  const at = starts ?? Array.from({ length: n }, (_, i) => i);
  const best = new Float64Array(at.length + 1).fill(Infinity);
  const next = new Int32Array(at.length);
  best[at.length] = 0;
  for (let i = at.length - 1; i >= 0; i--)
    for (let j = i + 1; j <= at.length; j++) {
      const cost = S[at[i]] * size(at[i], at[j] ?? n) + perFile + best[j];
      if (cost < best[i]) [best[i], next[i]] = [cost, j];
    }
  const cuts = [];
  for (let i = 0; i < at.length; i = next[i]) cuts.push(at[i]);
  return { cuts, cost: n ? best[0] : 0 };
}

/** Every legal partition of a list of n candidates: 2^(n-1) of them. */
export const allCuts = (n) =>
  Array.from({ length: 2 ** Math.max(0, n - 1) }, (_, mask) =>
    [0, ...Array.from({ length: Math.max(0, n - 1) }, (_, i) => i + 1).filter((i) => mask & (1 << (i - 1)))]);

export const oracle = (n, cost) =>
  allCuts(n).reduce((best, cuts) => {
    const value = cost(cuts);
    return value < best.cost ? { cuts, cost: value } : best;
  }, { cuts: [0], cost: Infinity });

export const uniform = (n, rows) =>
  Array.from({ length: Math.max(1, Math.ceil(n / rows)) }, (_, i) => i * rows);

/** Blocks of first, first * factor, ... rows, none above cap. */
export function growing(n, first, { factor = 2, cap = Infinity } = {}) {
  const cuts = [0];
  for (let rows = first; cuts.at(-1) + Math.round(rows) < n; rows = Math.min(rows * factor, cap))
    cuts.push(cuts.at(-1) + Math.round(rows));
  return cuts;
}

/** Largest ratio, over every T, to a reader that knew T and had one file of exactly that length. */
export function worstRatio(cuts, n, header, row) {
  let read = 0;
  let worst = 1;
  for (const [a, b] of blocks(cuts, n)) {
    read += header + row * (b - a);
    // Within a block the bytes stay the same and the ideal grows, so its first position is worst.
    worst = Math.max(worst, read / (header + row * (a + 1)));
  }
  return worst;
}

/** The longest blocks that keep worstRatio at most `ratio`. Null if they cannot cover the list. */
export function fewestFiles(n, header, row, ratio) {
  const cuts = [0];
  for (;;) {
    const start = cuts.at(-1);
    // ratio * ideal(start) >= cuts.length * header + row * next
    const next = Math.floor((ratio * (header + row * (start + 1)) - cuts.length * header) / row + 1e-9);
    if (next >= n) return cuts;
    if (next <= start) return null;
    cuts.push(next);
  }
}

/** Round the continuous choice. The exact 1 + H/(H+r) guarantee requires an integral H/r. */
export const breakEven = (header, row) => Math.max(1, Math.round(1 + header / row));

/**
 * What the pages of one search read. `ends[j]` is the T of page j. Returns the running totals after
 * each page. Each page starts with one block. Every further round takes up to twice the rows of the
 * round before, at least one block and at most 32. With blocks of one length these are the 1, 2, 4
 * ... 32 blocks of contains(). Blocks that double in length are read one at a time.
 */
export function traverse(cuts, n, size, ends, { skip } = {}) {
  const all = blocks(cuts, n).filter(([a, b]) => !skip?.(a, b));
  // The last block can be short. Plan with the length that its neighbours have.
  const lengths = all.map(([a, b]) => (b === n && a ? Math.max(b - a, a - cuts.at(-2)) : b - a));
  const total = { bytes: 0, requests: 0, rounds: 0, largest: 0 };
  let next = 0;
  return ends.map((end) => {
    const waits = [];
    for (let target = 0; next < all.length && all[next][0] <= end; ) {
      const files = [];
      let rows = 0;
      do {
        files.push(size(...all[next]));
        rows += lengths[next++];
      } while (next < all.length && files.length < 32 && rows + lengths[next] <= target);
      const bytes = sum(files);
      total.bytes += bytes;
      total.requests += files.length;
      total.rounds++;
      total.largest = Math.max(total.largest, bytes);
      waits.push(files);
      target = 2 * rows;
    }
    return { ...total, waits };
  });
}

/** Milliseconds for rounds that each wait one round trip and then share the bandwidth. */
export const latency = (waits, { rtt, mbps }) =>
  sum(waits.map((files) => rtt + (sum(files) * 8) / (mbps * 1000)));
