# Holdout protocol for #131

Freeze this before inspecting the corpus or running any holdout search. Use #130
(559021e), Node 24 and the lockfile. Smoke-test only on synthetic rows.
Exclude MoMA and Aozora. No parameter search after opening the holdout.

- Use the first 4096 nonempty trimmed ASCII lines containing at least two
  consecutive letters from the locked TypeScript lib.dom.d.ts, in source order.
  Keep duplicates. IDs start at 1. Search NFKC lowercase titles in ID order.
- For each of lengths two and three, rank contiguous lowercase ASCII letter
  strings by descending document frequency then ascending code point.
  Take ranks 1, 3, 10, 30, 100 and 300 with equal weight. This unseen mix
  tests frequent and tail searches, including verification of longer strings.
  It is not a production trace.
- Compare omission, auto, powers of two from 32 through 2048, per-token
  (32 through df 512, otherwise 128), and variable (32 then blocks of 256).
  The two experimental layouts use the same shared-file planner and reader
  with matching chunk arithmetic. No filters. One isolated process per build.
- Start each search cold. Follow pages of 20 and 50 to exhaustion. Check
  every ID, order and hasMore against a scan. For continuation p = 0, .5, 1
  weight page j's incremental costs by p^(j-1). Report mean bytes and reads,
  and median and p95 of query totals (conditional expectations over stopping).
- Predict bytes offline with exact stopping ranks and measured full payload:
  charge non-posting reads in full and prorate posting bytes by the fraction
  of logical batches required sequentially. Report mean absolute error divided
  by mean measured bytes per workload. This tests the equal-cost approximation
  including the effect of speculation. It is not a pre-build predictor.
- Record local elapsed times and model two links (5 ms RTT at 100 Mbit/s
  and 80 ms at 10 Mbit/s). Charge one RTT per group of overlapping file
  reads plus payload at shared bandwidth. Exclude compute from link estimates.
  No HTTP claims. Record output file count, total bytes including manifest,
  manifest bytes, build time and process peak RSS.
- Feasible means at most 5000 files and 64 MiB output. Compare each mean to
  the minimum feasible mean including experimental variants. Consider replacing
  auto only if feasible on all runs, reducing first-page mean bytes by at
  least 20% for both limits without increasing full bytes or either modeled
  mean latency by over 10% at any limit or p. Require independent replication
  before shipping. Otherwise keep auto and report workload dependence.
- One pass per variant, no timing retries. Stop on any correctness failure,
  missing rank, no feasible baseline or ten minutes per variant. Document
  instrumentation repairs and reruns. Do not tune on this holdout.
