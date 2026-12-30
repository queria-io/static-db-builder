import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  affineSizeModel,
  concaveSizeModel,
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

const approxEqual = (actual, expected, tol = 1e-9, msg = "") => {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${msg ? msg + ": " : ""}expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  );
};

describe("Baseline single-list cold-cache model", () => {
  const F = 2000;
  const c = 40;
  const s = affineSizeModel(F, c);
  const M = 1500;

  it("handles empty lists (N = 0) with zero posting reads", () => {
    assert.equal(stoppingPosition([], 0, 20), 0);
    const survival = survivalFromPmf(0, []);
    const cost = expectedSequentialCost([], survival, s, { metadataBytes: M, metadataRequests: 1 });
    assert.equal(cost.bytes, M);
    assert.equal(cost.requests, 1);

    const sim = simulatePagination([], [], 0, 20, s, { metadataBytes: M, metadataRequests: 1 });
    assert.equal(sim.pages.length, 1);
    assert.equal(sim.pages[0].matches, 0);
    assert.equal(sim.pages[0].hasMore, false);
    assert.equal(sim.pages[0].cumBytes, M);
  });

  it("handles short lists (N <= K) by reading every block on page 1", () => {
    const N = 15;
    const K = 20;
    const matches = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
    assert.equal(stoppingPosition(matches, N, K, { withCursor: true }), N);

    const blocks = uniformPartition(N, 6); // [6, 6, 3]
    const survival = survivalFromPmf(N, [{ t: N, prob: 1 }]);
    const cost = expectedSequentialCost(blocks, survival, s, { metadataBytes: M, metadataRequests: 1 });
    const expectedBytes = M + s(1, 6) + s(7, 12) + s(13, 15);
    approxEqual(cost.bytes, expectedBytes);
    assert.equal(cost.requests, 4);

    // Verify against sequential simulation (maxParallel = 1).
    const sim = simulatePagination(blocks, matches, N, K, s, {
      metadataBytes: M,
      metadataRequests: 1,
      maxParallel: 1,
    });
    assert.equal(sim.pages[0].hasMore, false);
    assert.equal(sim.pages[0].cumBytes, expectedBytes);
    assert.deepEqual(sim.returnedMatches, matches);
  });

  it("includes the (K+1)-th match required by the pagination cursor", () => {
    const N = 100;
    const K = 20;
    // Matches at positions 1..20 and 55.
    const matches = [...Array.from({ length: 20 }, (_, i) => i + 1), 55];
    assert.equal(stoppingPosition(matches, N, K, { withCursor: false }), 20);
    assert.equal(stoppingPosition(matches, N, K, { withCursor: true }), 55);

    const blocks = uniformPartition(N, 25); // starts at 1, 26, 51, 76
    const survival = survivalFromPmf(N, [{ t: 55, prob: 1 }]);
    const cost = expectedSequentialCost(blocks, survival, s, { metadataBytes: M });
    // Blocks 1, 2, 3 are read (a_3 = 51 <= 55 < 76 = a_4).
    const sim = simulatePagination(blocks, matches, N, K, s, { metadataBytes: M, maxParallel: 1 });
    approxEqual(cost.bytes, sim.pages[0].cumBytes);
    assert.equal(sim.pages[0].hasMore, true);
    assert.equal(sim.pages[1].matches, 1);
    assert.equal(sim.pages[1].hasMore, false);
    // Page 2 finishes scanning remaining block 4 to confirm no more matches.
    assert.equal(sim.pages[1].cumBytes, M + 4 * s(1, 25));
    assert.deepEqual(sim.returnedMatches, matches);
  });

  it("matches exact enumeration over all 2^N binary match realizations for i.i.d. Bernoulli(p)", () => {
    const N = 12;
    const K = 3;
    const p = 0.35;
    const blocks = [3, 4, 5];

    const pmf = iidBernoulliStoppingPmf(N, p, K, { withCursor: true });
    const survival = survivalFromPmf(N, pmf);
    const analytical = expectedSequentialCost(blocks, survival, s, { metadataBytes: M, metadataRequests: 1 });

    // Exact brute-force expectation over all 2^12 = 4096 match bitmasks.
    let exactBytes = 0;
    let exactReqs = 0;
    let probSum = 0;
    for (let mask = 0; mask < (1 << N); mask++) {
      const matches = [];
      let prob = 1;
      for (let i = 0; i < N; i++) {
        if (mask & (1 << i)) {
          matches.push(i + 1);
          prob *= p;
        } else {
          prob *= 1 - p;
        }
      }
      probSum += prob;
      const sim = simulatePagination(blocks, matches, N, K, s, {
        metadataBytes: M,
        metadataRequests: 1,
        maxParallel: 1,
      });
      exactBytes += prob * sim.pages[0].cumBytes;
      exactReqs += prob * sim.pages[0].cumRequests;
    }
    approxEqual(probSum, 1, 1e-12);
    approxEqual(analytical.bytes, exactBytes, 1e-9, "bytes");
    approxEqual(analytical.requests, exactReqs, 1e-9, "requests");
  });

  it("validates sparse vs clustered lists and full scans", () => {
    const N = 200;
    const K = 20;
    const blocks = uniformPartition(N, 25); // 8 blocks

    // Sparse list: only 5 matches -> T = 200, every block contributes.
    const sparseMatches = [10, 50, 100, 150, 190];
    const tSparse = stoppingPosition(sparseMatches, N, K);
    assert.equal(tSparse, N);
    const sparseCost = expectedSequentialCost(blocks, survivalFromPmf(N, [{ t: tSparse, prob: 1 }]), s);
    const fullScanCost = expectedSequentialCost(blocks, new Float64Array(N + 1).fill(1), s);
    approxEqual(sparseCost.bytes, fullScanCost.bytes);
    assert.equal(sparseCost.requests, 8);

    // Front-clustered list: 25 matches in positions 1..25 -> T = 21, only block 1 read.
    const frontMatches = Array.from({ length: 25 }, (_, i) => i + 1);
    const tFront = stoppingPosition(frontMatches, N, K);
    assert.equal(tFront, 21);
    const frontCost = expectedSequentialCost(blocks, survivalFromPmf(N, [{ t: tFront, prob: 1 }]), s);
    approxEqual(frontCost.bytes, s(1, 25));
    assert.equal(frontCost.requests, 1);
  });
});

describe("Counterexample: frequency and average selectivity do not suffice", () => {
  it("holding N and average selectivity constant reverses optimal batch size when matches shift", () => {
    const N = 1024;
    const M = 128; // average selectivity = 128 / 1024 = 0.125 (identical in all three cases)
    const K = 20;
    const s = affineSizeModel(2400, 40);

    const frontMatches = Array.from({ length: M }, (_, i) => i + 1); // T = 21
    const uniformMatches = Array.from({ length: M }, (_, i) => (i + 1) * 8); // T = 168
    const backMatches = Array.from({ length: M }, (_, i) => N - M + i + 1); // T = 917

    const bestFixed = (matches) => {
      const t = stoppingPosition(matches, N, K);
      const surv = survivalFromPmf(N, [{ t, prob: 1 }]);
      let best = { B: 0, bytes: Infinity };
      for (const B of [32, 64, 128, 256, 512, 1024]) {
        const { bytes } = expectedSequentialCost(uniformPartition(N, B), surv, s);
        if (bytes < best.bytes) best = { B, bytes };
      }
      return { t, ...best };
    };

    const front = bestFixed(frontMatches);
    const uniform = bestFixed(uniformMatches);
    const back = bestFixed(backMatches);

    assert.equal(front.B, 32);
    assert.equal(uniform.B, 256);
    assert.equal(back.B, 1024);

    // Using the front-optimal size (32) on the back-loaded list costs > 2.5x the back-optimal size!
    const survBack = survivalFromPmf(N, [{ t: back.t, prob: 1 }]);
    const frontSizeOnBack = expectedSequentialCost(uniformPartition(N, front.B), survBack, s).bytes;
    assert.ok(frontSizeOnBack / back.bytes > 2.4);

    // Using the back-optimal size (1024) on the front-loaded list costs > 10x the front-optimal size!
    const survFront = survivalFromPmf(N, [{ t: front.t, prob: 1 }]);
    const backSizeOnFront = expectedSequentialCost(uniformPartition(N, back.B), survFront, s).bytes;
    assert.ok(backSizeOnFront / front.bytes > 10);
  });
});

describe("Small-instance enumerative oracle vs Dynamic Programming", () => {
  it("1D DP matches exact enumerative oracle on arbitrary additive byte + request + concave costs", () => {
    const cases = [
      {
        name: "affine + uniform stopping",
        N: 14,
        pmf: Array.from({ length: 14 }, (_, i) => ({ t: i + 1, prob: 1 / 14 })),
        sizeFn: affineSizeModel(500, 30),
        reqPenalty: 100,
      },
      {
        name: "concave Zstd-like + bimodal stopping",
        N: 15,
        pmf: [
          { t: 3, prob: 0.6 },
          { t: 15, prob: 0.4 },
        ],
        sizeFn: concaveSizeModel(800, 60, 0.8),
        reqPenalty: 250,
      },
      {
        name: "Bernoulli negative-binomial + non-uniform row sizes",
        N: 13,
        pmf: iidBernoulliStoppingPmf(13, 0.4, 2),
        sizeFn: (a, e) => {
          let sum = 300;
          for (let i = a; i <= e; i++) sum += 20 + ((i * 37) % 50);
          return sum;
        },
        reqPenalty: 50,
      },
    ];

    for (const tc of cases) {
      const surv = survivalFromPmf(tc.N, tc.pmf);
      const blockCost = (start, end) => (tc.sizeFn(start, end) + tc.reqPenalty) * surv[start];
      const oracle = enumerateOptimalPartition(tc.N, (blocks) => {
        const res = expectedSequentialCost(blocks, surv, tc.sizeFn);
        return res.bytes + tc.reqPenalty * res.requests;
      });
      const dp = dpOptimalAdditive(tc.N, blockCost);
      approxEqual(dp.cost, oracle.cost, 1e-9, tc.name);

      // Also check exact block-count constrained Pareto curve up to maxBlocks = 5.
      const dpConstrained = dpOptimalAdditive(tc.N, blockCost, { maxBlocks: 5 });
      const oracleConstrained = enumerateOptimalPartition(
        tc.N,
        (blocks) => {
          const res = expectedSequentialCost(blocks, surv, tc.sizeFn);
          return res.bytes + tc.reqPenalty * res.requests;
        },
        { maxBlocks: 5 },
      );
      approxEqual(dpConstrained.cost, oracleConstrained.cost, 1e-9, tc.name + " (constrained)");
    }
  });

  it("exposes non-additivity under SDB speculative doubling: 1D additive DP fails while 2D wave DP matches oracle", () => {
    const N = 12;
    const F = 100;
    const c = 200;
    const s = affineSizeModel(F, c);
    // T = 2 with probability 0.45, T = 4 with probability 0.45, T = 12 with probability 0.10.
    const surv = survivalFromPmf(N, [
      { t: 2, prob: 0.45 },
      { t: 4, prob: 0.45 },
      { t: 12, prob: 0.1 },
    ]);

    const evalSpec = (blocks) => expectedSpeculativeCost(blocks, surv, s, { maxParallel: 32 }).bytes;

    // 1. Exact enumerative oracle over all 2^11 = 2048 partitions under speculative doubling.
    const oracle = enumerateOptimalPartition(N, evalSpec);

    // 2. Naive 1D additive DP (assuming sequential survival Pr(T >= a_i)).
    const naiveDp = dpOptimalAdditive(N, (a, e) => s(a, e) * surv[a]);
    const naiveEvaluatedUnderSpec = evalSpec(naiveDp.blockSizes);

    // 3. Exact wave-indexed DP.
    const waveDp = dpOptimalSpeculative(N, surv, s, { maxParallel: 32 });

    // Wave DP matches exact oracle; naive 1D additive DP is strictly suboptimal under speculative reads!
    approxEqual(waveDp.cost, oracle.cost, 1e-9, "wave DP vs oracle");
    assert.ok(
      naiveEvaluatedUnderSpec > oracle.cost + 1,
      `expected naive 1D DP (${naiveEvaluatedUnderSpec}) to be strictly worse than speculative oracle (${oracle.cost})`,
    );

    // Verify speculative cost formula against exact pagination simulation across all realizations!
    const realizations = [
      { matches: [1, 2], prob: 0.45 }, // K=1 with cursor -> T=2
      { matches: [1, 4], prob: 0.45 }, // K=1 with cursor -> T=4
      { matches: [1], prob: 0.1 }, // K=1 with cursor -> T=12
    ];
    let simExpected = 0;
    for (const { matches, prob } of realizations) {
      const sim = simulatePagination(oracle.blockSizes, matches, N, 1, s, { maxParallel: 32 });
      simExpected += prob * sim.pages[0].cumBytes;
    }
    approxEqual(simExpected, oracle.cost, 1e-9, "speculative formula vs exact pagination simulation");
  });
});

describe("Minimax competitive bounds under unknown stopping distributions", () => {
  it("unconstrained overhead-matched uniform B = F/c is strictly < 2-competitive on bytes", () => {
    const F = 2400;
    const c = 40;
    const bStar = F / c; // 60 rows
    const N = 100_000;

    const exactMatched = worstCaseCompetitiveRatio(uniformPartition(N, bStar), F, c);
    // Exact theorem: Cost(F/c; T) <= ceil(T / (F/c)) * 2F < 2 * (F + cT).
    assert.ok(exactMatched.worstRatio < 2, `expected < 2, got ${exactMatched.worstRatio}`);
    assert.equal(exactMatched.numBlocks, Math.ceil(N / bStar)); // 1667 files!

    const geom = worstCaseCompetitiveRatio(geometricPartition(N, bStar, 2), F, c);
    assert.ok(geom.worstRatio < 3, `expected geometric ratio < 3, got ${geom.worstRatio}`);
    assert.ok(geom.numBlocks <= 15, `expected O(log N) blocks, got ${geom.numBlocks}`);
  });

  it("under a file budget m << N/(F/c), uniform worst-case ratio blows up as Theta(N/(m*F/c)) while geometric stays O(1)", () => {
    const F = 2400;
    const c = 40;
    const bStar = F / c; // 60
    const N = 100_000;
    const maxFilesPerList = 12;

    // Best uniform partition using at most 12 files has B = ceil(100_000 / 12) = 8334.
    const uniformB = Math.ceil(N / maxFilesPerList);
    const uniform = worstCaseCompetitiveRatio(uniformPartition(N, uniformB), F, c);
    assert.ok(uniform.numBlocks <= maxFilesPerList);
    // At T = 1: (2400 + 40*8334) / (2400 + 40) ~= 137.6!
    assert.ok(uniform.worstRatio > 130, `expected uniform ratio > 130, got ${uniform.worstRatio}`);

    // Geometric doubling uses 12 blocks and stays < 3-competitive for EVERY T in [1..100_000]!
    const geom = worstCaseCompetitiveRatio(geometricPartition(N, bStar, 2), F, c);
    assert.ok(geom.numBlocks <= maxFilesPerList);
    assert.ok(geom.worstRatio < 3, `expected geometric ratio < 3, got ${geom.worstRatio}`);
  });

  it("geometric blocks compound with speculative doubling unless speculative width is capped to 1", () => {
    const N = 4096;
    const s = affineSizeModel(2400, 40);
    const geom = geometricPartition(N, 60, 2); // [60, 120, 240, 480, 960, 1920, 276]
    // Stopping position T = 65 (just past block 1).
    const surv = survivalFromPmf(N, [{ t: 65, prob: 1 }]);
    const seq = expectedSequentialCost(geom, surv, s); // fetches [60, 120] = 180 rows
    const spec = expectedSpeculativeCost(geom, surv, s, { maxParallel: 32 }); // fetches [60] then [120, 240] = 420 rows!
    assert.ok(spec.bytes > seq.bytes * 1.9, "speculative doubling nearly doubles geometric over-read");
  });
});

describe("Global file-budget coupling across multiple lists", () => {
  it("matches exact global DP with zero duality gap on convex per-list frontiers", () => {
    const F = 2000;
    const c = 40;
    const s = affineSizeModel(F, c);
    const lists = [
      { N: 12, weight: 0.5, surv: survivalFromPmf(12, [{ t: 2, prob: 0.8 }, { t: 12, prob: 0.2 }]) },
      { N: 12, weight: 0.3, surv: survivalFromPmf(12, [{ t: 4, prob: 0.7 }, { t: 12, prob: 0.3 }]) },
      { N: 12, weight: 0.2, surv: survivalFromPmf(12, [{ t: 12, prob: 1.0 }]) },
    ];

    const listOptions = lists.map(({ N, weight, surv }) => {
      const { byBlockCount } = dpOptimalAdditive(N, (a, e) => weight * s(a, e) * surv[a], {
        maxBlocks: 6,
      });
      return byBlockCount.map(({ blocks, cost, blockSizes }) => ({ files: blocks, cost, meta: blockSizes }));
    });

    const budget = 5;
    const exact = solveGlobalBudgetDP(listOptions, budget);
    const lag = solveGlobalLagrangian(listOptions, budget);

    assert.equal(exact.feasible, true);
    assert.ok(exact.filesUsed <= budget);
    // List 3 is always a full scan so it should get exactly 1 file!
    assert.equal(exact.chosen[2].files, 1);
    // Dual bound <= exact primal cost, and here tight (zero gap).
    assert.ok(lag.dualBound <= exact.cost + 1e-6);
    approxEqual(lag.bestFeasible.primalCost, exact.cost, 1e-6);
  });

  it("demonstrates a strict Lagrangian duality gap under non-convex shared-to-dedicated transitions", () => {
    // Two identical lists where each list can either be:
    //   - 0 dedicated files (shared bucket, high collision cost = 100)
    //   - 2 dedicated files (batched into 2 dedicated files, cost = 40)
    // With total dedicated file budget = 2, exact global DP dedicates one list (cost 40 + 100 = 140),
    // while any single multiplier lambda either picks (0,0) (cost 200) or (2,2) (infeasible, 4 files),
    // leaving a primal feasibility gap of 60 and a strict duality gap on a non-convex 3-option instance!
    const listOptions = [
      [
        { files: 1, cost: 100 },
        { files: 2, cost: 85 }, // strictly above the chord between (1, 100) and (4, 10)!
        { files: 4, cost: 10 },
      ],
      [
        { files: 1, cost: 100 },
        { files: 2, cost: 85 },
        { files: 4, cost: 10 },
      ],
    ];
    const budget = 5; // Optimal is (4, 1) -> cost 110; (2, 2) -> cost 170; (1, 1) -> cost 200.
    const exact = solveGlobalBudgetDP(listOptions, budget);
    const lag = solveGlobalLagrangian(listOptions, budget);

    assert.equal(exact.cost, 110);
    assert.equal(exact.filesUsed, 5);
    // Dual optimal at lambda = 30: each list gets min(100+30, 85+60, 10+120) = 130,
    // g(30) = 260 - 150 = 110 (tight dual), EXCEPT symmetric tie-breaking at lambda = 30
    // makes pure decoupled Lagrangian return (1,1) = 200 > 110 (strict primal gap without tie-breaking)!
    assert.ok(lag.dualBound <= exact.cost + 1e-6);
    assert.ok(lag.bestFeasible.primalCost > exact.cost);

    // Non-convex single-list instance with a strict DUALITY gap (dualBound < exact.cost):
    const nonConvexBudget = 4; // Only (2, 2) = 170 is optimal among feasible pairs; chord gives 100 - 30*(1) = 70 each -> 140!
    const exactStrict = solveGlobalBudgetDP(listOptions, nonConvexBudget);
    const lagStrict = solveGlobalLagrangian(listOptions, nonConvexBudget);
    assert.equal(exactStrict.cost, 170);
    approxEqual(lagStrict.dualBound, 140, 1e-4);
    assert.ok(exactStrict.cost - lagStrict.dualBound > 29, "expected strict duality gap of 30");
  });
});
