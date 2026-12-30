/**
 * Unified analytical model, exact small-instance solver, exhaustive subset
 * enumerator, and workload-free planner for Issue #134:
 *   Joint dictionary sharding (B_D), shared posting sharding (B_S), and
 *   short-list dedicated promotion (S) under fixed file budgets, encoded
 *   dictionary inflation, and HTTP/1.1 + HTTP/2 latency.
 *
 * Zero external dependencies (Node.js >= 22).
 */

/** Reference HTTP profiles matching evaluation-plan.md. */
export const REFERENCE_NETWORKS = {
  N1: { id: "N1-broadband", rttMs: 15, bwMbps: 50, maxConns: 32, headerWireBytes: 120 },
  N2: { id: "N2-edge-cdn", rttMs: 40, bwMbps: 20, maxConns: 32, headerWireBytes: 120 },
  N3_H1: { id: "N3-mobile4g-h1", rttMs: 80, bwMbps: 10, maxConns: 6, headerWireBytes: 220 },
  N3_H2: { id: "N3-mobile4g-h2", rttMs: 80, bwMbps: 10, maxConns: 32, headerWireBytes: 120 },
  N4_H1: { id: "N4-3g-h1", rttMs: 200, bwMbps: 2, maxConns: 6, headerWireBytes: 220 },
};

/**
 * Exact probability distribution of R_D = number of distinct dictionary shards
 * touched when `k` independent keys hash uniformly into `B` shards.
 * Computed via exact dynamic programming (equivalent to B^{\underline{r}} * S_2(k, r) / B^k),
 * avoiding floating-point overflow on large factorials.
 *
 * Returns an array `pmf` of length `min(k, B) + 1` where `pmf[r] = Pr(R_D = r)`.
 */
export function distinctShardsPmf(B, k) {
  if (!Number.isInteger(B) || B < 1) throw new RangeError("B must be an integer >= 1");
  if (!Number.isInteger(k) || k < 0) throw new RangeError("k must be an integer >= 0");
  if (k === 0) return [1];
  const maxR = Math.min(k, B);
  let dp = new Float64Array(maxR + 1);
  dp[0] = 1;
  for (let step = 1; step <= k; step++) {
    const next = new Float64Array(maxR + 1);
    const limit = Math.min(step, maxR);
    for (let r = 1; r <= limit; r++) {
      const stay = dp[r] * (r / B);
      const grow = dp[r - 1] * ((B - (r - 1)) / B);
      next[r] = stay + grow;
    }
    dp = next;
  }
  return Array.from(dp);
}

/** Exact expected number of distinct shards touched: B * (1 - (1 - 1/B)^k). */
export function expectedDistinctShards(B, k) {
  if (k <= 0) return 0;
  return B * (1 - Math.pow(1 - 1 / B, k));
}

/** Exact probability that any given shard is touched by a k-key query: 1 - (1 - 1/B)^k. */
export function shardTouchProb(B, k) {
  if (k <= 0) return 0;
  return 1 - Math.pow(1 - 1 / B, k);
}

/**
 * Exact Round-1 dictionary metrics (expected shards, bytes, HTTP waves, and
 * latency in ms) for a k-bigram query on B_D dictionary shards.
 */
export function dictRound1Metrics({
  B_D,
  V_D,
  H_D,
  k,
  network = REFERENCE_NETWORKS.N3_H1,
}) {
  const pmf = distinctShardsPmf(B_D, k);
  const shardBytes = H_D + V_D / B_D;
  let expShards = 0;
  let expWaves = 0;
  let probMultiWave = 0;
  for (let r = 1; r < pmf.length; r++) {
    const p = pmf[r];
    expShards += r * p;
    const waves = Math.ceil(r / network.maxConns);
    expWaves += waves * p;
    if (waves > 1) probMultiWave += p;
  }
  const expBytes = expShards * shardBytes;
  const bytesPerMs = (network.bwMbps * 1_000_000) / 8 / 1000;
  const wireBytes = expBytes + expShards * network.headerWireBytes;
  const expLatencyMs = expWaves * network.rttMs + wireBytes / bytesPerMs;
  return {
    B_D,
    k,
    shardBytes,
    expShards,
    expBytes,
    expWaves,
    probMultiWave,
    expLatencyMs,
  };
}

/**
 * Expected Round-1 metrics averaged over a query-length distribution `kWeights`
 * (array of `{ k, prob }` summing to 1).
 */
export function expectedDictRound1({ B_D, V_D, H_D, kWeights, network = REFERENCE_NETWORKS.N3_H1 }) {
  let expShards = 0;
  let expBytes = 0;
  let expWaves = 0;
  let expLatencyMs = 0;
  let touchProb = 0;
  for (const { k, prob } of kWeights) {
    const m = dictRound1Metrics({ B_D, V_D, H_D, k, network });
    expShards += prob * m.expShards;
    expBytes += prob * m.expBytes;
    expWaves += prob * m.expWaves;
    expLatencyMs += prob * m.expLatencyMs;
    touchProb += prob * shardTouchProb(B_D, k);
  }
  return { B_D, expShards, expBytes, expWaves, expLatencyMs, touchProb };
}

/** Default uniform query-length distribution over k = 1..kMax (SDB default termsPerQuery = 8). */
export function uniformKWeights(kMax = 8) {
  return Array.from({ length: kMax }, (_, i) => ({ k: i + 1, prob: 1 / kMax }));
}

/**
 * Workload-free multi-key & HTTP/1.1-aware dictionary shard count planner.
 *
 * Evaluates powers of two B_D in [1, maxBuckets] against the unified Round-1
 * latency objective under Mobile 4G HTTP/1.1 (80ms / 10Mbps, maxConns = 6)
 * averaged over k = 1..kMax, while requiring that NO query length k in 1..kMax
 * regresses in Round-1 latency by more than `maxSingleKRatio` vs B_D = 1 AND
 * that bytes at k = kMax do not exceed `maxKBytesRatio` vs B_D = 1 when V_D is small.
 *
 * This naturally keeps B_D small (1..4) on small-alphabet dictionaries (preventing
 * SIZING.md's PyPI/dewiki/HTTP1.1 regressions) while scaling B_D aggressively on
 * high-cardinality CJK dictionaries where V_D >> k * H_D.
 */
export function planDictionaryBuckets({
  V_D,
  H_D,
  maxBuckets,
  kMax = 8,
  network = REFERENCE_NETWORKS.N3_H1,
  maxSingleKLatencyRatio = 1.05,
  maxSingleKBytesRatio = 1.1,
  minLatencyGainPct = 0.02,
}) {
  const cap = Math.max(1, 2 ** Math.floor(Math.log2(Math.max(1, maxBuckets))));
  if (V_D <= 0 || H_D <= 0) return { B_D: 1, reason: "empty" };

  const kWeights = uniformKWeights(kMax);
  const baseByK = kWeights.map(({ k }) => dictRound1Metrics({ B_D: 1, V_D, H_D, k, network }));
  const baseAvg = expectedDictRound1({ B_D: 1, V_D, H_D, kWeights, network });

  // Cap at Excess-1 storage bound (B_D <= round_pow2(V_D / H_D)) so dictionary files never exceed ~2x payload.
  const excess1Cap = 2 ** Math.max(0, Math.round(Math.log2(Math.max(1e-9, V_D / H_D))));
  const upperPow = Math.min(cap, excess1Cap);
  const candidates = [];
  for (let B = 1; B <= upperPow; B *= 2) {
    const avg = expectedDictRound1({ B_D: B, V_D, H_D, kWeights, network });
    let worstKLatencyRatio = 0;
    let worstKBytesRatio = 0;
    for (let i = 0; i < kWeights.length; i++) {
      const m = dictRound1Metrics({ B_D: B, V_D, H_D, k: kWeights[i].k, network });
      worstKLatencyRatio = Math.max(worstKLatencyRatio, m.expLatencyMs / baseByK[i].expLatencyMs);
      worstKBytesRatio = Math.max(worstKBytesRatio, m.expBytes / baseByK[i].expBytes);
    }
    const safe =
      worstKLatencyRatio <= maxSingleKLatencyRatio && worstKBytesRatio <= maxSingleKBytesRatio;
    candidates.push({
      B_D: B,
      ...avg,
      worstKLatencyRatio,
      worstKBytesRatio,
      safe,
    });
  }

  // Among safe candidates, pick the smallest B_D that is within `minLatencyGainPct`
  // of the minimum achievable Round-1 latency (tie-breaking toward fewer files/requests).
  const safeCandidates = candidates.filter((c) => c.safe);
  const pool = safeCandidates.length ? safeCandidates : [candidates[0]];
  let minLat = Infinity;
  for (const c of pool) if (c.expLatencyMs < minLat) minLat = c.expLatencyMs;

  let chosen = pool[0];
  for (const c of pool) {
    if (c.expLatencyMs <= minLat * (1 + minLatencyGainPct)) {
      chosen = c;
      break;
    }
  }
  // If a larger safe power of 2 cuts average bytes by >= 10% without raising latency, allow it.
  for (const c of pool) {
    if (
      c.B_D > chosen.B_D &&
      c.expBytes <= chosen.expBytes * 0.9 &&
      c.expLatencyMs <= chosen.expLatencyMs * 1.005
    ) {
      chosen = c;
    }
  }

  return {
    B_D: chosen.B_D,
    baseLatencyMs: baseAvg.expLatencyMs,
    chosenLatencyMs: chosen.expLatencyMs,
    chosenBytes: chosen.expBytes,
    chosenExpShards: chosen.expShards,
    worstKLatencyRatio: chosen.worstKLatencyRatio,
    worstKBytesRatio: chosen.worstKBytesRatio,
    candidates,
  };
}

/**
 * Exact evaluation of a specific promoted subset `promotedSet` (Set of item indices)
 * for a given short-list instance, fixed (B_D, B_S), and encoded dictionary cost model.
 *
 * Items: array of `{ id, d, w, postBucket, dictShard }` where `w` sums to > 0.
 * dictPenaltyFn(promotedIndices, items, B_D): returns delta V_D in bytes.
 */
export function evaluatePlacement({
  items,
  promotedSet,
  B_D,
  B_S,
  H_D,
  V_D,
  H_S,
  r_S,
  kWeights = uniformKWeights(8),
  network = REFERENCE_NETWORKS.N3_H1,
  dictPenaltyFn = () => 0,
}) {
  const totalW = items.reduce((s, it) => s + it.w, 0);
  if (totalW <= 0) throw new RangeError("Total weight must be > 0");

  // Group items by posting bucket (using item.postBucket % B_S if present, else hash).
  const buckets = new Map();
  for (let i = 0; i < items.length; i++) {
    const b = items[i].postBucket !== undefined ? items[i].postBucket : i % B_S;
    let list = buckets.get(b);
    if (!list) {
      list = [];
      buckets.set(b, list);
    }
    list.push(i);
  }

  let expPostingBytes = 0;
  let sharedFilesUsed = 0;
  let dedicatedFilesUsed = 0;
  let baselinePostingBytes = 0;

  for (const idxs of buckets.values()) {
    const fullRows = idxs.reduce((s, i) => s + items[i].d, 0);
    const fullW = idxs.reduce((s, i) => s + items[i].w, 0);
    baselinePostingBytes += (fullW / totalW) * (H_S + r_S * fullRows);

    const rem = [];
    for (const i of idxs) {
      if (promotedSet.has(i)) {
        dedicatedFilesUsed++;
        expPostingBytes += (items[i].w / totalW) * (H_S + r_S * items[i].d);
      } else {
        rem.push(i);
      }
    }
    if (rem.length > 0) {
      sharedFilesUsed++;
      const remRows = rem.reduce((s, i) => s + items[i].d, 0);
      const remW = rem.reduce((s, i) => s + items[i].w, 0);
      expPostingBytes += (remW / totalW) * (H_S + r_S * remRows);
    }
  }

  const promotedArr = Array.from(promotedSet).sort((a, b) => a - b);
  const deltaVD = dictPenaltyFn(promotedArr, items, B_D);
  const baseDict = expectedDictRound1({ B_D, V_D, H_D, kWeights, network });
  const newDict = expectedDictRound1({ B_D, V_D: V_D + deltaVD, H_D, kWeights, network });

  const postingSavings = baselinePostingBytes - expPostingBytes;
  const dictPenaltyBytes = newDict.expBytes - baseDict.expBytes;
  const netByteGain = postingSavings - dictPenaltyBytes;

  const bytesPerMs = (network.bwMbps * 1_000_000) / 8 / 1000;
  const round2LatencyMs = network.rttMs + (expPostingBytes + network.headerWireBytes) / bytesPerMs;
  const totalBytes = newDict.expBytes + expPostingBytes;
  const totalLatencyMs = newDict.expLatencyMs + round2LatencyMs;
  const occupiedBuckets = buckets.size;
  // Total files = B_D + sharedFilesUsed + dedicatedFilesUsed (note: empty hash buckets write 0 files in SDB).
  const totalFiles = B_D + sharedFilesUsed + dedicatedFilesUsed;
  const extraFiles = sharedFilesUsed + dedicatedFilesUsed - occupiedBuckets;

  return {
    B_D,
    B_S,
    promotedCount: promotedArr.length,
    promotedIds: promotedArr.map((i) => items[i].id),
    extraFiles,
    totalFiles,
    deltaVD,
    postingSavings,
    dictPenaltyBytes,
    netByteGain,
    expDictBytes: newDict.expBytes,
    expPostingBytes,
    totalBytes,
    round1LatencyMs: newDict.expLatencyMs,
    round2LatencyMs,
    totalLatencyMs,
  };
}

/**
 * Exact O(n log n) greedy bucket-aware allocator under fixed (B_D, B_S),
 * monotone weights w_i = phi(d_i), and cardinality-only dictionary penalty
 * `deltaVDByCount(k)`.
 *
 * Returns the optimal subset for every budget K in 0..maxExtraFiles AND the
 * unconstrained net-optimal K* maximizing (postingSavings - dictPenaltyBytes).
 */
export function solveBucketAwareExact({
  items,
  B_D,
  B_S,
  H_D,
  V_D,
  H_S,
  r_S,
  maxExtraFiles,
  kWeights = uniformKWeights(8),
  network = REFERENCE_NETWORKS.N3_H1,
  deltaVDByCount = () => 0,
}) {
  const totalW = items.reduce((s, it) => s + it.w, 0);
  const buckets = new Map();
  for (let i = 0; i < items.length; i++) {
    const b = items[i].postBucket !== undefined ? items[i].postBucket : i % B_S;
    let list = buckets.get(b);
    if (!list) {
      list = [];
      buckets.set(b, list);
    }
    list.push(i);
  }

  // Generate exact diminishing marginal gains in each bucket by removing largest d first,
  // leaving at least 1 item in every occupied bucket.
  const moves = [];
  for (const idxs of buckets.values()) {
    if (idxs.length <= 1) continue;
    const sorted = [...idxs].sort((a, b) => items[b].d - items[a].d || items[b].w - items[a].w || a - b);
    let remRows = sorted.reduce((s, i) => s + items[i].d, 0);
    let remW = sorted.reduce((s, i) => s + items[i].w, 0);
    for (let step = 0; step < sorted.length - 1; step++) {
      const idx = sorted[step];
      const d = items[idx].d;
      const w = items[idx].w;
      const gain = (r_S * (w * (remRows - d) + d * (remW - w))) / totalW;
      moves.push({ idx, gain, step });
      remRows -= d;
      remW -= w;
    }
  }

  moves.sort((a, b) => b.gain - a.gain || a.step - b.step || a.idx - b.idx);
  const cap = Math.min(maxExtraFiles ?? moves.length, moves.length);
  const touchProb = expectedDictRound1({ B_D, V_D, H_D, kWeights, network }).touchProb;

  const byBudget = [];
  const promoted = new Set();
  let cumPostingSavings = 0;

  let best = null;
  for (let k = 0; k <= cap; k++) {
    if (k > 0) {
      promoted.add(moves[k - 1].idx);
      cumPostingSavings += moves[k - 1].gain;
    }
    const deltaVD = deltaVDByCount(k);
    const dictPen = touchProb * deltaVD;
    const netGain = cumPostingSavings - dictPen;
    const entry = {
      K: k,
      promotedSet: new Set(promoted),
      postingSavings: cumPostingSavings,
      deltaVD,
      dictPenaltyBytes: dictPen,
      netByteGain: netGain,
    };
    byBudget.push(entry);
    if (!best || entry.netByteGain > best.netByteGain + 1e-12) {
      best = entry;
    }
  }

  return { byBudget, best };
}

/**
 * Exhaustive 2^n subset enumerator for small instances (n <= 16), used to verify
 * exact optimality of solvers and expose counterexamples when assumptions fail.
 */
export function solveExhaustiveSubsets({
  items,
  B_D,
  B_S,
  H_D,
  V_D,
  H_S,
  r_S,
  maxExtraFiles,
  kWeights = uniformKWeights(8),
  network = REFERENCE_NETWORKS.N3_H1,
  dictPenaltyFn = () => 0,
  objective = "bytes", // "bytes" | "latency"
}) {
  const n = items.length;
  if (n > 18) throw new RangeError("Exhaustive enumeration is intended for small instances (n <= 18)");

  const bestByExtra = new Map();
  let overallBest = null;
  const totalMasks = 1 << n;

  for (let mask = 0; mask < totalMasks; mask++) {
    const promotedSet = new Set();
    for (let i = 0; i < n; i++) {
      if ((mask & (1 << i)) !== 0) promotedSet.add(i);
    }
    const ev = evaluatePlacement({
      items,
      promotedSet,
      B_D,
      B_S,
      H_D,
      V_D,
      H_S,
      r_S,
      kWeights,
      network,
      dictPenaltyFn,
    });
    if (maxExtraFiles !== undefined && ev.extraFiles > maxExtraFiles) continue;
    const score = objective === "latency" ? ev.totalLatencyMs : ev.totalBytes;

    const prevK = bestByExtra.get(ev.extraFiles);
    const prevKScore = prevK ? (objective === "latency" ? prevK.totalLatencyMs : prevK.totalBytes) : Infinity;
    if (score < prevKScore - 1e-12) {
      bestByExtra.set(ev.extraFiles, ev);
    }
    const bestScore = overallBest
      ? objective === "latency"
        ? overallBest.totalLatencyMs
        : overallBest.totalBytes
      : Infinity;
    if (score < bestScore - 1e-12) {
      overallBest = ev;
    }
  }

  return { bestByExtra, overallBest };
}

/**
 * Exhaustive joint optimizer over all power-of-two (B_D, B_S) and all 2^n subsets S
 * satisfying B_D + sharedFiles + dedicatedFiles <= totalFileBudget.
 */
export function solveExhaustiveJoint({
  baseItems, // items with deterministic hash function hashFn(id, B_S)
  hashFn,
  dictHashFn,
  totalFileBudget,
  H_D,
  V_D,
  H_S,
  r_S,
  kWeights = uniformKWeights(8),
  network = REFERENCE_NETWORKS.N3_H1,
  dictPenaltyFn = () => 0,
  objective = "bytes",
}) {
  let best = null;
  const maxPow = Math.max(1, 2 ** Math.floor(Math.log2(Math.max(1, totalFileBudget))));

  for (let B_D = 1; B_D <= maxPow; B_D *= 2) {
    for (let B_S = 1; B_S <= maxPow; B_S *= 2) {
      if (B_D + 1 > totalFileBudget) continue;
      const items = baseItems.map((it) => ({
        ...it,
        postBucket: hashFn(it.id, B_S),
        dictShard: dictHashFn ? dictHashFn(it.id, B_D) : 0,
      }));
      const totalMasks = 1 << items.length;
      for (let mask = 0; mask < totalMasks; mask++) {
        const promotedSet = new Set();
        for (let i = 0; i < items.length; i++) {
          if ((mask & (1 << i)) !== 0) promotedSet.add(i);
        }
        const ev = evaluatePlacement({
          items,
          promotedSet,
          B_D,
          B_S,
          H_D,
          V_D,
          H_S,
          r_S,
          kWeights,
          network,
          dictPenaltyFn,
        });
        if (ev.totalFiles > totalFileBudget) continue;
        const score = objective === "latency" ? ev.totalLatencyMs : ev.totalBytes;
        const bestScore = best ? (objective === "latency" ? best.totalLatencyMs : best.totalBytes) : Infinity;
        if (score < bestScore - 1e-12) {
          best = ev;
        }
      }
    }
  }
  return best;
}

/**
 * Exact shared-posting bucket sizer (Excess `e` rule, matching SIZING.md for k=1 postings).
 * Rounds to nearest power of two within `maxBuckets`.
 */
export function sharedBucketsFor(totalSharedRows, { H_S, r_S }, maxBuckets, excess = 1) {
  if (totalSharedRows <= 0 || H_S <= 0 || r_S <= 0) return 1;
  const raw = (totalSharedRows * r_S) / (H_S * excess);
  const ideal = 2 ** Math.max(0, Math.round(Math.log2(Math.max(1e-9, raw))));
  const cap = Math.max(1, 2 ** Math.floor(Math.log2(Math.max(1, maxBuckets))));
  return Math.min(ideal, cap);
}
