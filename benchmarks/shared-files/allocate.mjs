// A cold lookup reads the bucket of its key or its dedicated file.
// With additive row sizes and a constant header, the header and wanted
// rows are unavoidable. Two keys sharing a bucket add w_i*d_j + w_j*d_i
// unwanted rows, where d is df and w is 1 (uniform) or df (weighted).
// This pair cost is nondecreasing in each df. For a fixed number of
// extra files, exchanging a larger remaining key for a smaller one
// cannot increase the cost. Thus removing largest first is optimal
// within each bucket. Its successive gains decrease: each new key is
// no larger and has fewer partners. Merging these sequences by gain
// therefore solves the global limit. Equal gains must respect prefixes.
//
// The df baseline ignores neighbors and ranks by df alone. All modes
// keep at least one key per bucket. Input terms are distinct. BigInt
// keeps the weighted products exact. Time O(n log n), space O(n).
export function allocate(items, limit, mode) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw Error("Invalid file limit");
  if (!["uniform", "weighted", "df"].includes(mode)) throw Error("Unknown placement rule");
  const buckets = new Map();
  for (const { term, df, bucket } of items) {
    if (!(typeof df === "bigint" || Number.isSafeInteger(df)) || df <= 0)
      throw Error("Invalid document frequency");
    if (!buckets.has(bucket)) buckets.set(bucket, []);
    buckets.get(bucket).push({ term, size: BigInt(df) });
  }

  const choices = [];
  for (const group of buckets.values()) {
    group.sort((a, b) => a.size === b.size ? byTerm(a, b) : a.size > b.size ? -1 : 1);
    let rest = group.reduce((sum, item) => sum + item.size, 0n);
    for (let rank = 0; rank + 1 < group.length; rank++) {
      const { term, size } = group[rank];
      rest -= size;
      const neighbors = BigInt(group.length - rank - 1);
      const gain = mode === "df" ? size :
        mode === "uniform" ? rest + neighbors * size : 2n * size * rest;
      choices.push({ term, rank, gain });
    }
  }
  choices.sort((a, b) => a.gain === b.gain
    ? a.rank - b.rank || byTerm(a, b)
    : a.gain > b.gain ? -1 : 1);
  return choices.slice(0, limit).map(item => item.term);
}

function byTerm(a, b) {
  return a.term < b.term ? -1 : a.term > b.term ? 1 : 0;
}
