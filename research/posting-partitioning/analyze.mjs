/**
 * Reproducible analysis script generating exact numerical tables and counterexamples
 * cited in `research/posting-partitioning/theory.md`.
 *
 * Run with: node research/posting-partitioning/analyze.mjs
 */

import {
  affineSizeModel,
  dpOptimalAdditive,
  dpOptimalSpeculative,
  enumerateOptimalPartition,
  expectedSequentialCost,
  expectedSpeculativeCost,
  geometricPartition,
  iidBernoulliStoppingPmf,
  simulatePagination,
  solveGlobalBudgetDP,
  solveGlobalLagrangian,
  stoppingPosition,
  survivalFromPmf,
  uniformPartition,
  worstCaseCompetitiveRatio,
} from "./model.mjs";

const round = (x, digits = 2) => Number(x.toFixed(digits));

console.log("=== 1. Sufficiency Counterexample (N=1024, M=128, selectivity=0.125, K=20, F=2400B, c=40B/row) ===");
{
  const N = 1024;
  const M = 128;
  const K = 20;
  const s = affineSizeModel(2400, 40);
  const scenarios = {
    front: Array.from({ length: M }, (_, i) => i + 1),
    periodic: Array.from({ length: M }, (_, i) => (i + 1) * 8),
    back: Array.from({ length: M }, (_, i) => N - M + i + 1),
  };
  const sizes = [32, 64, 128, 256, 512, 1024];
  for (const [label, matches] of Object.entries(scenarios)) {
    const t = stoppingPosition(matches, N, K);
    const surv = survivalFromPmf(N, [{ t, prob: 1 }]);
    const row = { scenario: label, T: t };
    for (const B of sizes) {
      row["B=" + B] = Math.round(expectedSequentialCost(uniformPartition(N, B), surv, s).bytes);
    }
    const geom = expectedSequentialCost(geometricPartition(N, 60, 2), surv, s);
    row["geom(60,2)"] = Math.round(geom.bytes);
    console.log(row);
  }
}

console.log("\n=== 2. Minimax Competitive Ratio: Best Uniform vs Geometric Doubling (F=2400B, c=40B/row) ===");
{
  const F = 2400;
  const c = 40;
  const b0 = Math.round(F / c); // 60
  for (const N of [256, 1024, 4096, 16384, 65536, 262144]) {
    let bestU = { B: 0, worstRatio: Infinity, numBlocks: 0 };
    for (const B of [16, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024, 1536, 2048, 3072, 4096, 8192]) {
      if (B > N) continue;
      const r = worstCaseCompetitiveRatio(uniformPartition(N, B), F, c);
      if (r.worstRatio < bestU.worstRatio) bestU = { B, ...r };
    }
    const g = worstCaseCompetitiveRatio(geometricPartition(N, b0, 2), F, c);
    const matchedFileB = Math.ceil(N / g.numBlocks);
    const uBudgeted = worstCaseCompetitiveRatio(uniformPartition(N, matchedFileB), F, c);
    console.log({
      N,
      bestUnconstrainedUniformB: bestU.B,
      unconstrainedUniformRatio: round(bestU.worstRatio, 3),
      unconstrainedUniformFiles: bestU.numBlocks,
      geomFiles: g.numBlocks,
      geomRatio: round(g.worstRatio, 3),
      sameFileBudgetUniformB: matchedFileB,
      sameFileBudgetUniformRatio: round(uBudgeted.worstRatio, 3),
    });
  }
}

console.log("\n=== 3. Sequential vs Speculative Doubling Oracle & DP Comparison (N=12, F=100, c=200) ===");
{
  const N = 12;
  const s = affineSizeModel(100, 200);
  const surv = survivalFromPmf(N, [
    { t: 2, prob: 0.45 },
    { t: 4, prob: 0.45 },
    { t: 12, prob: 0.1 },
  ]);
  const seqOracle = enumerateOptimalPartition(N, (b) => expectedSequentialCost(b, surv, s).bytes);
  const seqDp = dpOptimalAdditive(N, (a, e) => s(a, e) * surv[a]);
  const specOracle = enumerateOptimalPartition(N, (b) => expectedSpeculativeCost(b, surv, s).bytes);
  const specDp = dpOptimalSpeculative(N, surv, s);
  const seqOptUnderSpec = expectedSpeculativeCost(seqDp.blockSizes, surv, s);
  console.log({
    seqOracle: { cost: round(seqOracle.cost), blocks: seqOracle.blockSizes },
    seqDp: { cost: round(seqDp.cost), blocks: seqDp.blockSizes },
    seqDpEvaluatedUnderSpeculative: {
      bytes: round(seqOptUnderSpec.bytes),
      rounds: round(seqOptUnderSpec.rounds, 3),
    },
    specOracle: { cost: round(specOracle.cost), blocks: specOracle.blockSizes },
    specWaveDp: { cost: round(specDp.cost), blocks: specDp.blockSizes },
  });
}

console.log("\n=== 4. Closed-Form vs Exact Optimal Uniform B across Selectivity & Network Scenarios ===");
{
  // N = 4000, K = 20, F = 2400B, c = 40B/row (typical short-title Parquet V2 Zstd)
  const N = 4000;
  const K = 20;
  const F = 2400;
  const c = 40;
  const s = affineSizeModel(F, c);
  for (const [label, p, rttMs, bwMbps] of [
    ["High selectivity (p=0.5), Bytes only", 0.5, 0, Infinity],
    ["Medium selectivity (p=0.1), Bytes only", 0.1, 0, Infinity],
    ["Low selectivity (p=0.01), Bytes only", 0.01, 0, Infinity],
    ["High selectivity (p=0.5), Edge 40ms / 20Mbps", 0.5, 40, 20],
    ["Medium selectivity (p=0.1), Edge 40ms / 20Mbps", 0.1, 40, 20],
    ["High selectivity (p=0.5), Mobile 80ms / 10Mbps", 0.5, 80, 10],
    ["High selectivity (p=0.5), 3G 200ms / 2Mbps", 0.5, 200, 2],
  ]) {
    const pmf = iidBernoulliStoppingPmf(N, p, K, { withCursor: true });
    const surv = survivalFromPmf(N, pmf);
    const eT = pmf.reduce((acc, { t, prob }) => acc + t * prob, 0);
    // Equivalent byte penalty per sequential round: RTT * BW (in bytes).
    const rttBytes = Number.isFinite(bwMbps) ? (rttMs / 1000) * ((bwMbps * 1e6) / 8) : 0;
    const analyticB = Math.min(N, Math.sqrt(((F + rttBytes) * eT) / c));

    let bestSeq = { B: 0, obj: Infinity };
    let bestSpec = { B: 0, obj: Infinity };
    for (const B of [16, 32, 64, 128, 256, 512, 1024, 2048, 4000]) {
      const blocks = uniformPartition(N, B);
      const seq = expectedSequentialCost(blocks, surv, s);
      const seqObj = seq.bytes + rttBytes * seq.rounds;
      if (seqObj < bestSeq.obj) bestSeq = { B, obj: seqObj };
      const spec = expectedSpeculativeCost(blocks, surv, s);
      const specObj = spec.bytes + rttBytes * spec.rounds;
      if (specObj < bestSpec.obj) bestSpec = { B, obj: specObj };
    }
    console.log({
      scenario: label,
      ET: round(eT, 1),
      rttEquivBytes: Math.round(rttBytes),
      analyticB: Math.round(analyticB),
      bestPow2SeqB: bestSeq.B,
      bestPow2SpecB: bestSpec.B,
    });
  }
}

console.log("\n=== 5. Global File-Budget Coupling: Non-Convex Duality Gap Example ===");
{
  const listOptions = [
    [
      { files: 1, cost: 100 },
      { files: 2, cost: 85 },
      { files: 4, cost: 10 },
    ],
    [
      { files: 1, cost: 100 },
      { files: 2, cost: 85 },
      { files: 4, cost: 10 },
    ],
  ];
  for (const budget of [2, 3, 4, 5, 6, 8]) {
    const exact = solveGlobalBudgetDP(listOptions, budget);
    const lag = solveGlobalLagrangian(listOptions, budget);
    console.log({
      budget,
      exactCost: exact.cost,
      exactFiles: exact.chosen.map((o) => o.files),
      dualBound: round(lag.dualBound, 2),
      dualityGap: round(exact.cost - lag.dualBound, 2),
    });
  }
}

console.log("\n=== 6. Continuation Probability q Trade-off (N=4096, p=0.25, K=20, F=2400B, c=40B/row) ===");
{
  const N = 4096;
  const K = 20;
  const s = affineSizeModel(2400, 40);
  // Deterministic periodic realization with 1024 matches (every 4th candidate).
  const matches = Array.from({ length: 1024 }, (_, i) => (i + 1) * 4);
  const sizes = [32, 64, 128, 256, 512, 1024, 4096];
  const qs = [0, 0.25, 0.5, 0.8, 0.95, 1.0];

  for (const q of qs) {
    const row = { q };
    let best = { label: "", bytes: Infinity };
    for (const [label, blocks, maxParallel] of [
      ...sizes.map((B) => ["B=" + B, uniformPartition(N, B), 32]),
      ["geom(60,2)[spec]", geometricPartition(N, 60, 2), 32],
      ["geom(60,2)[seq]", geometricPartition(N, 60, 2), 1],
    ]) {
      const sim = simulatePagination(blocks, matches, N, K, s, { maxParallel });
      const P = sim.pages.length;
      // Probability of viewing page r (1-indexed): q^(r-1).
      // Marginal cost of page r is cumBytes[r] - cumBytes[r-1], so E[bytes] = sum_{r=1}^P q^(r-1) * deltaBytes_r.
      let expBytes = 0;
      let prev = 0;
      for (let r = 0; r < P; r++) {
        const delta = sim.pages[r].cumBytes - prev;
        expBytes += Math.pow(q, r) * delta;
        prev = sim.pages[r].cumBytes;
      }
      row[label] = Math.round(expBytes);
      if (expBytes < best.bytes) best = { label, bytes: expBytes };
    }
    row.best = best.label;
    console.log(row);
  }
}
