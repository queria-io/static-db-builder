import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  REFERENCE_NETWORKS,
  dictRound1Metrics,
  distinctShardsPmf,
  evaluatePlacement,
  expectedDictRound1,
  expectedDistinctShards,
  planDictionaryBuckets,
  sharedBucketsFor,
  solveBucketAwareExact,
  solveExhaustiveJoint,
  solveExhaustiveSubsets,
  uniformKWeights,
} from "./solver.mjs";

describe("Theorem 1: Multi-key coupon-collector dictionary sharding", () => {
  it("matches exact Stirling / Monte-Carlo expectation and sums to 1", () => {
    for (const B of [1, 2, 4, 8, 16, 64]) {
      for (const k of [1, 2, 4, 6, 8, 12]) {
        const pmf = distinctShardsPmf(B, k);
        const sum = pmf.reduce((a, b) => a + b, 0);
        assert.ok(Math.abs(sum - 1) < 1e-12, `PMF must sum to 1 (B=${B}, k=${k})`);

        let mean = 0;
        for (let r = 0; r < pmf.length; r++) mean += r * pmf[r];
        const closed = expectedDistinctShards(B, k);
        assert.ok(Math.abs(mean - closed) < 1e-11, `Mean ${mean} !== closed-form ${closed}`);
      }
    }
  });

  it("verifies Proposition 1.1: B_D=2 beats B_D=1 iff V_D > (2^k - 2) * H_D", () => {
    const H_D = 1500;
    for (const k of [1, 2, 3, 4, 6, 8]) {
      const thresh = (2 ** k - 2) * H_D;
      const below = Math.max(1, thresh - 10);
      const above = thresh + 10;

      if (thresh > 0) {
        const b1 = dictRound1Metrics({ B_D: 1, V_D: below, H_D, k });
        const b2 = dictRound1Metrics({ B_D: 2, V_D: below, H_D, k });
        assert.ok(b2.expBytes > b1.expBytes, `Below threshold at k=${k}, B=2 must NOT beat B=1`);
      }

      const a1 = dictRound1Metrics({ B_D: 1, V_D: above, H_D, k });
      const a2 = dictRound1Metrics({ B_D: 2, V_D: above, H_D, k });
      assert.ok(a2.expBytes < a1.expBytes, `Above threshold at k=${k}, B=2 MUST beat B=1`);
    }
  });

  it("reproduces Counterexample 3 (small-alphabet dictionary over-splitting vs CJK splitting)", () => {
    const H_D = 1500;
    // Small-alphabet corpus (like PyPI / English words): V_D = 12 KB
    const smallV = 12_000;
    const sizingBD = 2 ** Math.round(Math.log2(smallV / H_D)); // Excess 1 picks B_D = 8
    assert.equal(sizingBD, 8);

    const m1 = dictRound1Metrics({ B_D: 1, V_D: smallV, H_D, k: 8, network: REFERENCE_NETWORKS.N3_H1 });
    const m8 = dictRound1Metrics({ B_D: 8, V_D: smallV, H_D, k: 8, network: REFERENCE_NETWORKS.N3_H1 });
    // Excess 1 (B_D=8) strictly worsens BOTH bytes and HTTP/1.1 latency for k=8!
    assert.ok(m8.expBytes > m1.expBytes, "B_D=8 must read more bytes than B_D=1 on 12KB dict at k=8");
    assert.ok(m8.expLatencyMs > m1.expLatencyMs, "B_D=8 must be slower on HTTP/1.1 than B_D=1");
    assert.ok(Math.abs(m8.probMultiWave - 0.06969451904296875) < 1e-12, "Exact Stirling Pr(R_D > 6) for B=8, k=8");

    // Our unified planner keeps B_D = 1 on small-alphabet 12 KB dict:
    const planSmall = planDictionaryBuckets({ V_D: smallV, H_D, maxBuckets: 1024 });
    assert.equal(planSmall.B_D, 1, `Expected B_D=1 on 12KB dict, got ${planSmall.B_D}`);

    // On a high-cardinality CJK corpus (V_D = 300 KB), our unified planner splits aggressively within e=1 cap:
    const planCjk = planDictionaryBuckets({ V_D: 300_000, H_D, maxBuckets: 1024 });
    assert.ok(planCjk.B_D >= 64 && planCjk.B_D <= 256, `Expected 64..256 on 300KB CJK dict, got ${planCjk.B_D}`);
    assert.ok(planCjk.chosenLatencyMs < planCjk.baseLatencyMs * 0.55, "CJK splitting must dramatically cut latency");
  });
});

describe("Theorem 2: Exact bucket-aware solver vs exhaustive 2^n subset enumeration", () => {
  it("matches exhaustive 2^n enumeration across EVERY budget K on diverse small instances", () => {
    // 12 items across 4 buckets with skewed row counts, monotone weights w = d and w = 1,
    // and both zero and non-zero cardinality-only dictionary inflation.
    const rawItems = [
      { id: "a", d: 60, postBucket: 0 },
      { id: "b", d: 45, postBucket: 0 },
      { id: "c", d: 12, postBucket: 0 },
      { id: "d", d: 5, postBucket: 0 },
      { id: "e", d: 80, postBucket: 1 },
      { id: "f", d: 2, postBucket: 1 },
      { id: "g", d: 1, postBucket: 1 },
      { id: "h", d: 35, postBucket: 2 },
      { id: "i", d: 30, postBucket: 2 },
      { id: "j", d: 25, postBucket: 2 },
      { id: "k", d: 50, postBucket: 3 },
      { id: "l", d: 18, postBucket: 3 },
    ];

    for (const weightMode of ["df", "uniform"]) {
      for (const deltaPerKey of [0, 80, 600]) {
        const items = rawItems.map((it) => ({
          ...it,
          w: weightMode === "df" ? it.d : 1,
        }));
        const params = {
          items,
          B_D: 4,
          B_S: 4,
          H_D: 1500,
          V_D: 40_000,
          H_S: 1200,
          r_S: 18,
          kWeights: uniformKWeights(6),
        };
        const deltaVDByCount = (k) => k * deltaPerKey;
        const dictPenaltyFn = (promotedArr) => promotedArr.length * deltaPerKey;

        const exact = solveBucketAwareExact({ ...params, deltaVDByCount });
        const brute = solveExhaustiveSubsets({ ...params, dictPenaltyFn, objective: "bytes" });

        // Check every budget K = 0..n-occupiedBuckets
        for (const entry of exact.byBudget) {
          const ev = evaluatePlacement({ ...params, promotedSet: entry.promotedSet, dictPenaltyFn });
          const bruteK = brute.bestByExtra.get(entry.K);
          assert.ok(bruteK, `Missing exhaustive entry for K=${entry.K}`);
          assert.ok(
            Math.abs(ev.totalBytes - bruteK.totalBytes) < 1e-6,
            `Mismatch at weight=${weightMode} delta=${deltaPerKey} K=${entry.K}: solver=${ev.totalBytes} vs brute=${bruteK.totalBytes}`,
          );
        }

        // Check overall net optimum K*
        const bestEv = evaluatePlacement({ ...params, promotedSet: exact.best.promotedSet, dictPenaltyFn });
        assert.ok(
          Math.abs(bestEv.totalBytes - brute.overallBest.totalBytes) < 1e-6,
          `Overall optimum mismatch: solver=${bestEv.totalBytes} vs brute=${brute.overallBest.totalBytes}`,
        );
      }
    }
  });

  it("verifies Counterexample 1: row threshold df > tau loses to bucket-aware allocation", () => {
    const items = [
      { id: "crowded_40", d: 40, w: 40, postBucket: 0 },
      { id: "crowded_30", d: 30, w: 30, postBucket: 0 },
      { id: "lonely_80", d: 80, w: 80, postBucket: 1 },
      { id: "lonely_1", d: 1, w: 1, postBucket: 1 },
    ];
    const params = { items, B_D: 1, B_S: 2, H_D: 1000, V_D: 5000, H_S: 1000, r_S: 10 };
    const threshEv = evaluatePlacement({ ...params, promotedSet: new Set([2]) }); // picks lonely_80
    const aware = solveBucketAwareExact({ ...params, maxExtraFiles: 1 });
    const awareEv = evaluatePlacement({ ...params, promotedSet: aware.byBudget[1].promotedSet });

    assert.deepEqual(awareEv.promotedIds, ["crowded_40"]);
    assert.ok(
      Math.abs(awareEv.postingSavings / threshEv.postingSavings - 15) < 1e-12,
      `Expected exact 15x higher savings, got ${awareEv.postingSavings / threshEv.postingSavings}`,
    );
  });

  it("verifies Counterexample 2: encoded dictionary inflation reverses posting savings (GeoNames mechanism)", () => {
    const items = [
      { id: "a", d: 30, w: 30, postBucket: 0 },
      { id: "b", d: 15, w: 15, postBucket: 0 },
      { id: "c", d: 28, w: 28, postBucket: 1 },
      { id: "d", d: 12, w: 12, postBucket: 1 },
    ];
    const params = {
      items,
      B_D: 2,
      B_S: 2,
      H_D: 1500,
      V_D: 10_000,
      H_S: 1200,
      r_S: 10,
      kWeights: [{ k: 4, prob: 1 }], // touchProb = 1 - (1/2)^4 = 0.9375
    };
    // Dictionary-blind allocator promotes a and c (K=2)
    const blind = solveBucketAwareExact({ ...params, deltaVDByCount: () => 0 });
    assert.equal(blind.best.K, 2);

    // Actual compressed dictionary grows by 200 B per promoted key -> reverses total bytes!
    const deltaPerKey = 200;
    const blindReal = evaluatePlacement({
      ...params,
      promotedSet: blind.best.promotedSet,
      dictPenaltyFn: (arr) => arr.length * deltaPerKey,
    });
    assert.ok(blindReal.postingSavings > 0, "Posting bytes decreased");
    assert.ok(blindReal.netByteGain < 0, "Net total bytes MUST regress due to dictionary penalty");

    // Dictionary-aware solver chooses K=0 (keep shared!)
    const aware = solveBucketAwareExact({ ...params, deltaVDByCount: (k) => k * deltaPerKey });
    assert.equal(aware.best.K, 0);
  });

  it("verifies Counterexample 4: shard-step non-convexity and joint (B_D, B_S, S) budget coupling", () => {
    // 8 items with a per-touched-dictionary-shard step cost delta_0 = 600 B (non-convex!):
    // Promoting two keys that share dictShard=0 pays delta_0 once, whereas two keys in
    // different dictShards pay 2*delta_0. Exhaustive enumeration beats naive per-key greedy.
    const baseItems = [
      { id: 0, d: 40, w: 40 },
      { id: 1, d: 35, w: 35 },
      { id: 2, d: 34, w: 34 },
      { id: 3, d: 30, w: 30 },
      { id: 4, d: 28, w: 28 },
      { id: 5, d: 26, w: 26 },
      { id: 6, d: 20, w: 20 },
      { id: 7, d: 18, w: 18 },
    ];
    const hashFn = (id, B_S) => id % B_S;
    const dictHashFn = (id, B_D) => Math.floor(id / 2) % B_D;
    const dictPenaltyFn = (promotedArr, items) => {
      if (promotedArr.length === 0) return 0;
      const touched = new Set(promotedArr.map((i) => items[i].dictShard));
      return touched.size * 500 + promotedArr.length * 40;
    };

    // Fixed (B_D=2, B_S=2) spending 4 slots on dedicated promotion (total 8 files):
    const fixedItems = baseItems.map((it) => ({
      ...it,
      postBucket: hashFn(it.id, 2),
      dictShard: dictHashFn(it.id, 2),
    }));
    const fixedGreedy = solveBucketAwareExact({
      items: fixedItems,
      B_D: 2,
      B_S: 2,
      H_D: 1200,
      V_D: 18_000,
      H_S: 1200,
      r_S: 15,
      maxExtraFiles: 4,
      kWeights: uniformKWeights(6),
    });
    const fixedEv = evaluatePlacement({
      items: fixedItems,
      promotedSet: fixedGreedy.byBudget[4].promotedSet,
      B_D: 2,
      B_S: 2,
      H_D: 1200,
      V_D: 18_000,
      H_S: 1200,
      r_S: 15,
      kWeights: uniformKWeights(6),
      dictPenaltyFn,
    });

    // Exhaustive joint solver over all (B_D, B_S, S) within totalFileBudget = 8:
    const jointBest = solveExhaustiveJoint({
      baseItems,
      hashFn,
      dictHashFn,
      totalFileBudget: 8,
      H_D: 1200,
      V_D: 18_000,
      H_S: 1200,
      r_S: 15,
      kWeights: uniformKWeights(6),
      dictPenaltyFn,
      objective: "bytes",
    });

    assert.ok(jointBest.totalFiles <= 8);
    assert.ok(
      jointBest.totalBytes < fixedEv.totalBytes,
      `Joint (B_D=${jointBest.B_D}, B_S=${jointBest.B_S}, |S|=${jointBest.promotedCount}) totalBytes=${jointBest.totalBytes} must strictly beat fixed (2,2,+4) totalBytes=${fixedEv.totalBytes}`,
    );
  });
});

describe("Theorem 3: Shared-bucket doubling vs dedicated short-list promotion", () => {
  it("shows shared-bucket doubling beats dedicated promotion on uniform short lists with zero dictionary cost", () => {
    // 16 uniform short lists of 30 rows each, hashed into B_S=2 buckets (8 lists/bucket = 240 rows/bucket).
    // Spending +2 extra files:
    //   Option A: double B_S = 2 -> 4 (4 lists/bucket = 120 rows/bucket, 0 dict cost)
    //   Option B: keep B_S = 2, promote 2 lists (1 per bucket -> 7 lists = 210 rows/bucket + dict cost)
    const itemsB2 = Array.from({ length: 16 }, (_, i) => ({ id: i, d: 30, w: 30, postBucket: i % 2 }));
    const itemsB4 = Array.from({ length: 16 }, (_, i) => ({ id: i, d: 30, w: 30, postBucket: i % 4 }));
    const common = { B_D: 1, H_D: 1200, V_D: 8000, H_S: 1200, r_S: 15, kWeights: uniformKWeights(4) };

    const optA = evaluatePlacement({ ...common, items: itemsB4, B_S: 4, promotedSet: new Set() });
    const optB = evaluatePlacement({
      ...common,
      items: itemsB2,
      B_S: 2,
      promotedSet: new Set([0, 1]),
      dictPenaltyFn: (arr) => arr.length * 100,
    });

    assert.equal(optA.totalFiles, optB.totalFiles);
    assert.ok(optA.totalBytes < optB.totalBytes, "Doubling B_S must strictly beat promoting 2 uniform keys");
    assert.equal(optA.deltaVD, 0);
  });

  it("checks sharedBucketsFor respects power-of-two rounding and maxBuckets cap", () => {
    assert.equal(sharedBucketsFor(1000, { H_S: 1500, r_S: 15 }, 64, 1), 8); // 15000/1500 = 10 -> 8
    assert.equal(sharedBucketsFor(100000, { H_S: 1500, r_S: 15 }, 16, 1), 16); // capped at 16
  });
});
