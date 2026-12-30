/**
 * Analytical models, exact small-instance oracles, dynamic programming solvers,
 * and global file-budget optimizers for inverted-list partitioning on static hosts.
 *
 * Conventions:
 * - Candidate positions in a list of length N are 1-indexed: 1, 2, ..., N.
 * - A partition of {1, ..., N} into m contiguous blocks is represented by an array
 *   of block sizes [b_1, ..., b_m] with b_i >= 1 and sum(b_i) = N (empty [] for N = 0).
 * - Block i (0-indexed in JS arrays) starts at 1-indexed candidate position a_i
 *   and ends at e_i = a_i + b_i - 1.
 */

/**
 * Computes the 1-indexed stopping position T for a single page of size K
 * given a sorted array of 1-indexed verified match positions in a list of length N.
 *
 * For paginated search (withCursor = true), SDB scans until the (K+1)-th verified match
 * to determine `hasMore` accurately, or until position N if at most K matches exist.
 * For unpaginated `limit: K` (withCursor = false), SDB stops at the K-th verified match.
 *
 * @param {readonly number[]} matchPositions Sorted 1-indexed positions in [1, N].
 * @param {number} listLength Total candidate count N >= 0.
 * @param {number} pageSize Requested matches K >= 1.
 * @param {{ withCursor?: boolean }} [options]
 * @returns {number} Stopping position T in [0, N] (0 only when listLength === 0).
 */
export function stoppingPosition(matchPositions, listLength, pageSize, { withCursor = true } = {}) {
  if (!Number.isInteger(listLength) || listLength < 0) {
    throw new RangeError("listLength must be a non-negative integer");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError("pageSize must be a positive integer");
  }
  if (listLength === 0) return 0;
  const targetRank = withCursor ? pageSize + 1 : pageSize;
  if (matchPositions.length < targetRank) return listLength;
  const pos = matchPositions[targetRank - 1];
  if (pos < 1 || pos > listLength) {
    throw new RangeError(`match position ${pos} out of bounds [1, ${listLength}]`);
  }
  return pos;
}

/**
 * Converts a list of positive block sizes into explicit [start, end] 1-indexed intervals.
 *
 * @param {readonly number[]} blockSizes
 * @returns {{ index: number, start: number, end: number, size: number }[]}
 */
export function partitionBlocks(blockSizes) {
  let start = 1;
  return blockSizes.map((size, index) => {
    if (!Number.isInteger(size) || size < 1) {
      throw new RangeError(`invalid block size ${size}`);
    }
    const block = { index, start, end: start + size - 1, size };
    start += size;
    return block;
  });
}

/**
 * Creates a uniform fixed-size partition for list length N and batch size B.
 *
 * @param {number} listLength
 * @param {number} batchSize
 * @returns {number[]}
 */
export function uniformPartition(listLength, batchSize) {
  if (listLength === 0) return [];
  const blocks = [];
  let remaining = listLength;
  while (remaining > 0) {
    const size = Math.min(batchSize, remaining);
    blocks.push(size);
    remaining -= size;
  }
  return blocks;
}

/**
 * Creates a geometric variable-boundary partition: b_0, floor(b_0 * r), floor(b_0 * r^2), ...
 *
 * @param {number} listLength
 * @param {number} firstBlockSize
 * @param {number} [ratio=2]
 * @returns {number[]}
 */
export function geometricPartition(listLength, firstBlockSize, ratio = 2) {
  if (listLength === 0) return [];
  if (firstBlockSize < 1 || ratio <= 1) {
    throw new RangeError("firstBlockSize must be >= 1 and ratio must be > 1");
  }
  const blocks = [];
  let remaining = listLength;
  let current = firstBlockSize;
  while (remaining > 0) {
    const size = Math.min(Math.max(1, Math.round(current)), remaining);
    blocks.push(size);
    remaining -= size;
    current *= ratio;
  }
  return blocks;
}

/**
 * Builds the tail probability array tailProb[a] = Pr(T >= a) for a = 1..N
 * from a PMF over T in {1, ..., N}.
 *
 * @param {number} listLength
 * @param {readonly { t: number, prob: number }[]} pmf
 * @returns {Float64Array} Array of length listLength + 1 indexed by a in [1..listLength].
 */
export function survivalFromPmf(listLength, pmf) {
  const tail = new Float64Array(listLength + 1);
  if (listLength === 0) return tail;
  let totalProb = 0;
  for (const { t, prob } of pmf) {
    totalProb += prob;
    if (t < 1 || t > listLength) {
      throw new RangeError(`stopping position ${t} outside [1, ${listLength}]`);
    }
    tail[t] += prob;
  }
  if (Math.abs(totalProb - 1) > 1e-9) {
    throw new RangeError(`PMF probabilities must sum to 1 (got ${totalProb})`);
  }
  for (let a = listLength - 1; a >= 1; a--) {
    tail[a] += tail[a + 1];
  }
  return tail;
}

/**
 * Exact stopping-position PMF for i.i.d. Bernoulli(p) verification outcomes
 * on a list of length N, seeking targetRank verified matches (negative binomial truncated at N).
 *
 * @param {number} listLength N
 * @param {number} selectivity p in [0, 1]
 * @param {number} pageSize K >= 1
 * @param {{ withCursor?: boolean }} [options]
 * @returns {{ t: number, prob: number }[]}
 */
export function iidBernoulliStoppingPmf(listLength, selectivity, pageSize, { withCursor = true } = {}) {
  if (listLength === 0) return [];
  const r = withCursor ? pageSize + 1 : pageSize;
  const p = selectivity;
  if (p === 0 || listLength < r) return [{ t: listLength, prob: 1 }];
  if (p === 1) return [{ t: r, prob: 1 }];

  // Use log-gamma / iterative binomial ratio to avoid overflow.
  const pmf = [];
  let sumEarly = 0;
  // Pr(T = t) = C(t - 1, r - 1) * p^r * (1 - p)^(t - r) for t = r .. N - 1.
  let logProb = r * Math.log(p);
  for (let t = r; t <= listLength - 1; t++) {
    if (t > r) {
      logProb += Math.log(t - 1) - Math.log(t - r) + Math.log(1 - p);
    }
    const prob = Math.exp(logProb);
    pmf.push({ t, prob });
    sumEarly += prob;
  }
  pmf.push({ t: listLength, prob: Math.max(0, 1 - sumEarly) });
  return pmf;
}

/**
 * Standard affine compressed-block size model: s(start, end) = fixedOverhead + bytesPerRow * (end - start + 1).
 *
 * @param {number} fixedOverhead Parquet footer + page headers + Zstd frame header (bytes).
 * @param {number} bytesPerRow Marginal compressed bytes per posting row.
 */
export function affineSizeModel(fixedOverhead, bytesPerRow) {
  return (start, end) => fixedOverhead + bytesPerRow * (end - start + 1);
}

/**
 * Sub-linear (concave) compression size model: s(start, end) = fixedOverhead + c * b^gamma, 0 < gamma <= 1.
 * Captures improving Zstd/Parquet dictionary compression with larger block sizes.
 *
 * @param {number} fixedOverhead
 * @param {number} scale
 * @param {number} gamma
 */
export function concaveSizeModel(fixedOverhead, scale, gamma) {
  return (start, end) => fixedOverhead + scale * Math.pow(end - start + 1, gamma);
}

/**
 * Evaluates exact expected sequential bytes and requests for a partition under cold cache:
 *   E[bytes]    = metadataBytes + sum_i s(a_i, e_i) * Pr(T >= a_i)
 *   E[requests] = metadataRequests + sum_i Pr(T >= a_i)
 *
 * @param {readonly number[]} blockSizes
 * @param {Float64Array | readonly number[]} survival Tail probabilities Pr(T >= a) indexed by 1..N.
 * @param {(start: number, end: number) => number} blockBytes
 * @param {{ metadataBytes?: number, metadataRequests?: number }} [options]
 */
export function expectedSequentialCost(
  blockSizes,
  survival,
  blockBytes,
  { metadataBytes = 0, metadataRequests = 0 } = {},
) {
  const blocks = partitionBlocks(blockSizes);
  let bytes = metadataBytes;
  let requests = metadataRequests;
  for (const { start, end } of blocks) {
    const p = survival[start];
    bytes += blockBytes(start, end) * p;
    requests += p;
  }
  return { bytes, requests, rounds: requests };
}

/**
 * Computes the speculative wave schedule matching SDB's `contains.ts`:
 * round 1 fetches 1 block, round 2 fetches 2, round 3 fetches 4, ..., capped at maxParallel.
 *
 * Returns wave boundaries for a partition with `numBlocks` blocks:
 * each wave is `{ round, firstBlock, lastBlock }` (0-indexed block indices).
 *
 * @param {number} numBlocks
 * @param {number} [maxParallel=32]
 */
export function speculativeWaves(numBlocks, maxParallel = 32) {
  const waves = [];
  let next = 0;
  let width = 1;
  let round = 1;
  while (next < numBlocks) {
    const count = Math.min(width, numBlocks - next);
    waves.push({ round, firstBlock: next, lastBlock: next + count - 1, count });
    next += count;
    width = Math.min(width * 2, maxParallel);
    round++;
  }
  return waves;
}

/**
 * Evaluates exact expected bytes, requests, and sequential rounds for a single first-page fetch
 * under SDB's exponential doubling speculative read-ahead (`width = 1, 2, 4, ..., maxParallel`).
 *
 * Key non-additivity: wave w = [firstBlock..lastBlock] is fetched in its entirety whenever
 * T >= a_{firstBlock}, so every block j in wave w incurs probability Pr(T >= a_{firstBlock})
 * rather than Pr(T >= a_j)!
 *
 * @param {readonly number[]} blockSizes
 * @param {Float64Array | readonly number[]} survival
 * @param {(start: number, end: number) => number} blockBytes
 * @param {{ metadataBytes?: number, metadataRequests?: number, metadataRounds?: number, maxParallel?: number }} [options]
 */
export function expectedSpeculativeCost(
  blockSizes,
  survival,
  blockBytes,
  { metadataBytes = 0, metadataRequests = 0, metadataRounds = 0, maxParallel = 32 } = {},
) {
  const blocks = partitionBlocks(blockSizes);
  const waves = speculativeWaves(blocks.length, maxParallel);
  let bytes = metadataBytes;
  let requests = metadataRequests;
  let rounds = metadataRounds;
  for (const wave of waves) {
    const triggerStart = blocks[wave.firstBlock].start;
    const p = survival[triggerStart];
    let waveBytes = 0;
    for (let j = wave.firstBlock; j <= wave.lastBlock; j++) {
      waveBytes += blockBytes(blocks[j].start, blocks[j].end);
    }
    bytes += waveBytes * p;
    requests += wave.count * p;
    rounds += p;
  }
  return { bytes, requests, rounds };
}

/**
 * Simulates full multi-page traversal on a deterministic realization of match positions
 * (matching `src/plugins/engine/parquet/contains.ts` line-for-line for cursor buffering
 * and exponential window reset per page).
 *
 * Returns per-page cumulative bytes, requests, rounds, and peak buffered rows.
 *
 * @param {readonly number[]} blockSizes
 * @param {readonly number[]} matchPositions Sorted 1-indexed positions in [1, N].
 * @param {number} listLength N
 * @param {number} pageSize K
 * @param {(start: number, end: number) => number} blockBytes
 * @param {{ metadataBytes?: number, metadataRequests?: number, metadataRounds?: number, maxParallel?: number }} [options]
 */
export function simulatePagination(
  blockSizes,
  matchPositions,
  listLength,
  pageSize,
  blockBytes,
  { metadataBytes = 0, metadataRequests = 0, metadataRounds = 0, maxParallel = 32 } = {},
) {
  const blocks = partitionBlocks(blockSizes);
  const matchSet = new Set(matchPositions);

  let nextBlock = 0;
  let buffer = [];
  let offset = 0;
  let cumBytes = metadataBytes;
  let cumRequests = metadataRequests;
  let cumRounds = metadataRounds;
  let peakBufferRows = 0;
  const pages = [];
  const returnedMatches = [];

  for (;;) {
    let width = 1;
    const pageMatches = [];
    let hasMore = false;
    for (;;) {
      while (offset < buffer.length) {
        const pos = buffer[offset];
        if (matchSet.has(pos)) {
          if (pageMatches.length === pageSize) {
            hasMore = true;
            break;
          }
          pageMatches.push(pos);
        }
        offset++;
      }
      if (hasMore) break;
      if (nextBlock === blocks.length) break;

      const count = Math.min(width, blocks.length - nextBlock);
      const fetched = [];
      for (let i = 0; i < count; i++) {
        const b = blocks[nextBlock + i];
        cumBytes += blockBytes(b.start, b.end);
        cumRequests += 1;
        for (let pos = b.start; pos <= b.end; pos++) fetched.push(pos);
      }
      cumRounds += 1;
      nextBlock += count;
      buffer = fetched;
      offset = 0;
      peakBufferRows = Math.max(peakBufferRows, buffer.length);
      width = Math.min(width * 2, maxParallel);
    }
    returnedMatches.push(...pageMatches);
    pages.push({
      page: pages.length + 1,
      matches: pageMatches.length,
      hasMore,
      cumBytes,
      cumRequests,
      cumRounds,
    });
    if (!hasMore) break;
  }

  return { pages, returnedMatches, peakBufferRows, listLength };
}

/**
 * Exact small-instance enumerative oracle over all 2^(N-1) legal partitions of {1..N}.
 * Works for ANY objective function `evaluate(blockSizes) -> number`, whether additive or not.
 *
 * @param {number} listLength N (practical for N <= 20)
 * @param {(blockSizes: number[]) => number} evaluate
 * @param {{ maxBlocks?: number }} [options]
 */
export function enumerateOptimalPartition(listLength, evaluate, { maxBlocks = Infinity } = {}) {
  if (listLength === 0) {
    return { cost: evaluate([]), blockSizes: [], evaluated: 1 };
  }
  if (listLength > 22) {
    throw new RangeError(`listLength=${listLength} is too large for exact enumeration (> 22)`);
  }
  const totalMasks = 1 << (listLength - 1);
  let bestCost = Infinity;
  let bestBlocks = null;
  let evaluated = 0;

  for (let mask = 0; mask < totalMasks; mask++) {
    const blocks = [];
    let current = 1;
    for (let bit = 0; bit < listLength - 1; bit++) {
      if (mask & (1 << bit)) {
        blocks.push(current);
        current = 1;
      } else {
        current++;
      }
    }
    blocks.push(current);
    if (blocks.length > maxBlocks) continue;
    evaluated++;
    const cost = evaluate(blocks);
    if (cost < bestCost - 1e-12) {
      bestCost = cost;
      bestBlocks = blocks;
    }
  }
  return { cost: bestCost, blockSizes: bestBlocks, evaluated };
}

/**
 * Exact O(N^2) dynamic programming solver for additive block cost functions:
 *   totalCost = sum_{i=1}^m blockCost(a_i, e_i)
 *
 * Optionally accepts a block-count cap `maxBlocks` (O(N^2 * maxBlocks)) to trace
 * the exact cost-vs-file-count Pareto curve C*(m).
 *
 * @param {number} listLength N
 * @param {(start: number, end: number) => number} blockCost Cost of block [start..end] (1-indexed).
 * @param {{ maxBlocks?: number }} [options]
 */
export function dpOptimalAdditive(listLength, blockCost, { maxBlocks } = {}) {
  if (listLength === 0) return { cost: 0, blockSizes: [] };

  if (maxBlocks === undefined) {
    const dp = new Float64Array(listLength + 1).fill(Infinity);
    const prev = new Int32Array(listLength + 1).fill(-1);
    dp[0] = 0;
    for (let end = 1; end <= listLength; end++) {
      for (let start = 1; start <= end; start++) {
        const candidate = dp[start - 1] + blockCost(start, end);
        if (candidate < dp[end] - 1e-12) {
          dp[end] = candidate;
          prev[end] = start - 1;
        }
      }
    }
    const blockSizes = [];
    for (let cur = listLength; cur > 0; cur = prev[cur]) {
      blockSizes.push(cur - prev[cur]);
    }
    blockSizes.reverse();
    return { cost: dp[listLength], blockSizes };
  }

  const M = Math.min(maxBlocks, listLength);
  // dp[m][end] = min cost to partition 1..end into exactly m blocks.
  const dp = Array.from({ length: M + 1 }, () => new Float64Array(listLength + 1).fill(Infinity));
  const prev = Array.from({ length: M + 1 }, () => new Int32Array(listLength + 1).fill(-1));
  dp[0][0] = 0;
  for (let m = 1; m <= M; m++) {
    for (let end = m; end <= listLength; end++) {
      for (let start = m; start <= end; start++) {
        const candidate = dp[m - 1][start - 1] + blockCost(start, end);
        if (candidate < dp[m][end] - 1e-12) {
          dp[m][end] = candidate;
          prev[m][end] = start - 1;
        }
      }
    }
  }
  const byBlockCount = [];
  let bestCost = Infinity;
  let bestM = 1;
  for (let m = 1; m <= M; m++) {
    const cost = dp[m][listLength];
    const blockSizes = [];
    if (Number.isFinite(cost)) {
      let cur = listLength;
      for (let k = m; k >= 1; k--) {
        const p = prev[k][cur];
        blockSizes.push(cur - p);
        cur = p;
      }
      blockSizes.reverse();
    }
    byBlockCount.push({ blocks: m, cost, blockSizes });
    if (cost < bestCost - 1e-12) {
      bestCost = cost;
      bestM = m;
    }
  }
  return { cost: bestCost, blockSizes: byBlockCount[bestM - 1].blockSizes, byBlockCount };
}

/**
 * Exact wave-indexed DP for SDB's speculative exponential doubling (`width = 1, 2, 4, ..., maxParallel`).
 *
 * Because all blocks in wave w share the trigger probability Pr(T >= a_{firstBlock(w)}),
 * the problem is NOT additive over single blocks, but IS additive over WAVES when we track
 * the wave index w!
 *
 * Each wave w has width W_w = min(2^(w-1), maxParallel) and can contain k in [1, W_w] blocks
 * (for non-final waves, k = W_w; for the final wave reaching N, 1 <= k <= W_w).
 * Given a wave covering [start..end] split into k blocks, every block in the wave is multiplied
 * by the SAME probability Pr(T >= start), so minimizing the wave's internal byte sum is simply
 * minimizing sum_{j=1}^k s(B_j) over k blocks inside [start..end]!
 *
 * @param {number} listLength N
 * @param {Float64Array | readonly number[]} survival
 * @param {(start: number, end: number) => number} blockBytes
 * @param {{ roundPenalty?: number, requestPenalty?: number, maxParallel?: number, maxBlocks?: number }} [options]
 */
export function dpOptimalSpeculative(
  listLength,
  survival,
  blockBytes,
  { roundPenalty = 0, requestPenalty = 0, maxParallel = 32, maxBlocks = listLength } = {},
) {
  if (listLength === 0) return { cost: 0, blockSizes: [] };
  const capBlocks = Math.min(maxBlocks, listLength);

  // Precompute minBytes[k][start][end] = min sum of blockBytes partitioning [start..end] into k blocks.
  // For small N, O(N^3 * maxWaveWidth) or simpler: wave-by-wave DP over (waveIndex, endPos, blocksUsed).
  // Even cleaner: since within a wave all blocks share `p = survival[waveStart]`, we only need
  // innerMinBytes(start, end, k) for k <= min(maxParallel, end - start + 1).
  const maxW = Math.min(maxParallel, capBlocks);
  const inner = Array.from({ length: listLength + 1 }, () =>
    Array.from({ length: maxW + 1 }, () => new Float64Array(listLength + 1).fill(Infinity)),
  );
  const innerPrev = Array.from({ length: listLength + 1 }, () =>
    Array.from({ length: maxW + 1 }, () => new Int32Array(listLength + 1).fill(-1)),
  );
  for (let start = 1; start <= listLength; start++) {
    for (let end = start; end <= listLength; end++) {
      inner[start][1][end] = blockBytes(start, end);
      innerPrev[start][1][end] = start - 1;
    }
    for (let k = 2; k <= Math.min(maxW, listLength - start + 1); k++) {
      for (let end = start + k - 1; end <= listLength; end++) {
        for (let split = start + k - 1; split <= end; split++) {
          const cand = inner[start][k - 1][split - 1] + blockBytes(split, end);
          if (cand < inner[start][k][end] - 1e-12) {
            inner[start][k][end] = cand;
            innerPrev[start][k][end] = split - 1;
          }
        }
      }
    }
  }

  // Build wave widths until total blocks >= capBlocks.
  const waveWidths = [];
  let sumW = 0;
  let w = 1;
  while (sumW < capBlocks) {
    waveWidths.push(w);
    sumW += w;
    w = Math.min(w * 2, maxParallel);
  }

  const numWaves = waveWidths.length;
  // dp[waveIdx][end] = min cost to cover 1..end using waves 0..waveIdx (0-indexed),
  // where waves 0..waveIdx-1 are completely full (waveWidths[r] blocks each).
  const dp = Array.from({ length: numWaves + 1 }, () => new Float64Array(listLength + 1).fill(Infinity));
  const choice = Array.from({ length: numWaves + 1 }, () =>
    Array.from({ length: listLength + 1 }, () => null),
  );
  dp[0][0] = 0;

  let bestCost = Infinity;
  let bestState = null;
  let blocksBeforeWave = 0;

  for (let r = 0; r < numWaves; r++) {
    const width = waveWidths[r];
    for (let prevEnd = blocksBeforeWave; prevEnd < listLength; prevEnd++) {
      const base = dp[r][prevEnd];
      if (!Number.isFinite(base)) continue;
      const waveStart = prevEnd + 1;
      const p = survival[waveStart];

      // Option A: this wave is full (width blocks) and ends at `end <= listLength`.
      if (blocksBeforeWave + width <= capBlocks) {
        const minEnd = waveStart + width - 1;
        for (let end = minEnd; end <= listLength; end++) {
          const waveCost = p * (inner[waveStart][width][end] + width * requestPenalty + roundPenalty);
          const cand = base + waveCost;
          if (cand < dp[r + 1][end] - 1e-12) {
            dp[r + 1][end] = cand;
            choice[r + 1][end] = { prevEnd, k: width };
          }
          if (end === listLength && cand < bestCost - 1e-12) {
            bestCost = cand;
            bestState = { r: r + 1, end: listLength, prevEnd, k: width };
          }
        }
      }

      // Option B: this wave is the FINAL wave (ends at listLength) with 1 <= k < width blocks.
      const maxK = Math.min(width - 1, capBlocks - blocksBeforeWave, listLength - waveStart + 1);
      for (let k = 1; k <= maxK; k++) {
        const waveCost = p * (inner[waveStart][k][listLength] + k * requestPenalty + roundPenalty);
        const cand = base + waveCost;
        if (cand < bestCost - 1e-12) {
          bestCost = cand;
          bestState = { r: r + 1, end: listLength, prevEnd, k };
        }
      }
    }
    blocksBeforeWave += width;
  }

  // Reconstruct blocks from bestState backwards.
  const waveList = [];
  let curR = bestState.r;
  let curEnd = bestState.end;
  let curPrevEnd = bestState.prevEnd;
  let curK = bestState.k;
  while (curR > 0) {
    waveList.push({ start: curPrevEnd + 1, end: curEnd, k: curK });
    curR--;
    curEnd = curPrevEnd;
    if (curR > 0) {
      const ch = choice[curR][curEnd];
      curPrevEnd = ch.prevEnd;
      curK = ch.k;
    }
  }
  waveList.reverse();

  const blockSizes = [];
  for (const { start, end, k } of waveList) {
    const sub = [];
    let cur = end;
    for (let j = k; j >= 1; j--) {
      const p = innerPrev[start][j][cur];
      sub.push(cur - p);
      cur = p;
    }
    sub.reverse();
    blockSizes.push(...sub);
  }
  return { cost: bestCost, blockSizes };
}

/**
 * Exact Multiple-Choice Knapsack DP for global file-budget coupling across V lists.
 *
 * Each list t provides options: array of `{ files, cost, meta }` (with positive integer `files`).
 * Minimizes sum_t cost_t subject to sum_t files_t <= totalFileBudget.
 *
 * @param {readonly (readonly { files: number, cost: number, meta?: unknown }[])[]} listOptions
 * @param {number} totalFileBudget
 */
export function solveGlobalBudgetDP(listOptions, totalFileBudget) {
  const V = listOptions.length;
  let dp = new Float64Array(totalFileBudget + 1).fill(Infinity);
  dp[0] = 0;
  const back = [];

  for (let t = 0; t < V; t++) {
    const next = new Float64Array(totalFileBudget + 1).fill(Infinity);
    const picked = new Int32Array(totalFileBudget + 1).fill(-1);
    const opts = listOptions[t];
    for (let b = 0; b <= totalFileBudget; b++) {
      if (!Number.isFinite(dp[b])) continue;
      for (let i = 0; i < opts.length; i++) {
        const nb = b + opts[i].files;
        if (nb > totalFileBudget) continue;
        const cand = dp[b] + opts[i].cost;
        if (cand < next[nb] - 1e-12) {
          next[nb] = cand;
          picked[nb] = i;
        }
      }
    }
    dp = next;
    back.push(picked);
  }

  let bestCost = Infinity;
  let bestFiles = -1;
  for (let b = 0; b <= totalFileBudget; b++) {
    if (dp[b] < bestCost - 1e-12) {
      bestCost = dp[b];
      bestFiles = b;
    }
  }
  if (!Number.isFinite(bestCost)) return { feasible: false, cost: Infinity, filesUsed: 0, chosen: [] };

  const chosen = new Array(V);
  let curB = bestFiles;
  for (let t = V - 1; t >= 0; t--) {
    const idx = back[t][curB];
    chosen[t] = listOptions[t][idx];
    curB -= chosen[t].files;
  }
  return { feasible: true, cost: bestCost, filesUsed: bestFiles, chosen };
}

/**
 * Evaluates the Lagrangian dual for global file-budget coupling:
 *   g(lambda) = sum_t min_{opt in options_t} (opt.cost + lambda * opt.files) - lambda * totalFileBudget
 *
 * Returns the dual lower bound and the primal allocation at a given multiplier lambda >= 0.
 *
 * @param {readonly (readonly { files: number, cost: number, meta?: unknown }[])[]} listOptions
 * @param {number} totalFileBudget
 * @param {number} lambda
 */
export function evaluateLagrangian(listOptions, totalFileBudget, lambda) {
  const chosen = [];
  let primalCost = 0;
  let filesUsed = 0;
  let lagrangianSum = 0;
  for (const opts of listOptions) {
    let best = opts[0];
    let bestVal = best.cost + lambda * best.files;
    for (let i = 1; i < opts.length; i++) {
      const val = opts[i].cost + lambda * opts[i].files;
      if (val < bestVal - 1e-12 || (Math.abs(val - bestVal) <= 1e-12 && opts[i].files < best.files)) {
        best = opts[i];
        bestVal = val;
      }
    }
    chosen.push(best);
    primalCost += best.cost;
    filesUsed += best.files;
    lagrangianSum += bestVal;
  }
  return {
    lambda,
    dualValue: lagrangianSum - lambda * totalFileBudget,
    primalCost,
    filesUsed,
    feasible: filesUsed <= totalFileBudget,
    chosen,
  };
}

/**
 * Maximizes the concave piecewise-linear Lagrangian dual g(lambda) over lambda >= 0
 * using binary search on the subgradient (filesUsed - totalFileBudget).
 *
 * @param {readonly (readonly { files: number, cost: number, meta?: unknown }[])[]} listOptions
 * @param {number} totalFileBudget
 */
export function solveGlobalLagrangian(listOptions, totalFileBudget) {
  const zero = evaluateLagrangian(listOptions, totalFileBudget, 0);
  if (zero.feasible) {
    return { dualBound: zero.primalCost, bestFeasible: zero, lambda: 0 };
  }
  let lo = 0;
  let hi = 1;
  while (!evaluateLagrangian(listOptions, totalFileBudget, hi).feasible && hi < 1e15) {
    hi *= 2;
  }
  let bestDual = -Infinity;
  let bestFeasible = evaluateLagrangian(listOptions, totalFileBudget, hi);
  for (let iter = 0; iter < 80; iter++) {
    const mid = (lo + hi) / 2;
    const res = evaluateLagrangian(listOptions, totalFileBudget, mid);
    if (res.dualValue > bestDual) bestDual = res.dualValue;
    if (res.feasible) {
      if (res.primalCost < bestFeasible.primalCost) bestFeasible = res;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  const hiRes = evaluateLagrangian(listOptions, totalFileBudget, hi);
  if (hiRes.dualValue > bestDual) bestDual = hiRes.dualValue;
  if (hiRes.feasible && hiRes.primalCost < bestFeasible.primalCost) bestFeasible = hiRes;
  return { dualBound: bestDual, bestFeasible, lambda: hi };
}

/**
 * Computes the worst-case competitive ratio of a partition `blockSizes` against the
 * hindsight-optimal partition for each deterministic stopping position T in {1, ..., N},
 * under sequential reads and affine block cost `F + c * b`.
 *
 * For a known deterministic stopping position T, the hindsight-optimal partition puts
 * all elements [1..T] in a single block of size T, paying cost F + c * T (ignoring the
 * unread tail [T+1..N]).
 *
 * @param {readonly number[]} blockSizes
 * @param {number} fixedOverhead F > 0
 * @param {number} bytesPerRow c > 0
 * @param {{ requestPenalty?: number }} [options]
 */
export function worstCaseCompetitiveRatio(blockSizes, fixedOverhead, bytesPerRow, { requestPenalty = 0 } = {}) {
  const blocks = partitionBlocks(blockSizes);
  const N = blocks.length ? blocks.at(-1).end : 0;
  const effF = fixedOverhead + requestPenalty;
  let worstRatio = 1;
  let worstT = 0;

  let blockIdx = 0;
  let cumCost = 0;
  for (let t = 1; t <= N; t++) {
    while (blockIdx < blocks.length && blocks[blockIdx].start <= t) {
      cumCost += effF + bytesPerRow * blocks[blockIdx].size;
      blockIdx++;
    }
    const hindsightOpt = effF + bytesPerRow * t;
    const ratio = cumCost / hindsightOpt;
    if (ratio > worstRatio) {
      worstRatio = ratio;
      worstT = t;
    }
  }
  return { worstRatio, worstT, listLength: N, numBlocks: blocks.length };
}
