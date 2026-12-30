# Frozen follow-up to #136

Test generalization to new source files. Hold the same cost, gate and
workload definitions as [the development study](../PLAN.md) except as
specified here. No default changes or tuning on outcomes.

- Use Japan Post office addresses (columns 4–7), Goodbooks-10k titles
  with author, year, language, ISBN, rating, ratings count and book ID,
  OpenFlights airport names with country as a filter, and 40,000 Spanish
  Wikipedia article titles in a deterministic MD5 sample. These are new
  inputs, with possible geographic and topical overlap. Use 95,000 files
  and repeat Spanish at 2,000. Do not count that repeat as a fifth source.
- Use joint sizing capped at the #137 header-equivalent dictionary
  target. Keep the #136 posting budget fallback. Compare stock, #138,
  hard cap six on this bounded layout, the previous wave rule on it
  and the new expected benefit rule locally.
- For each index, generate training, gate and test strings in that order.
  Use typing and lookup with seeds (13611,13612), (13621,13622) and
  (13631,13632), respectively. Exclude texts from previous stages.
  Keep repetitions within each stage. Draw 300, 60 and 300 per mix.
  Use identical test queries for all variants. Check ordered top 20 IDs
  against scans on every search. Stop on mismatch or a build over 600 s.
- Group partial lookups by potential extra posting waves
  ceil(log2(ceil(minDf/batch)+1))-1 and deferred H1 waves ceil(files/6).
  Compare hard cap with completing the dictionary on identical training
  queries. Estimate conditional expected savings as mean paired J(hard)
  minus J(complete), including extra GETs and rounds. Reopen if each
  protocol has positive expected savings and at least two distinct
  training strings support the bin. Otherwise keep the hard cap.
  No query log, test labels or corpus-specific constants.
- Freeze per-index decisions before gate queries. Apply the original
  guard against stock before evaluation. Require all selected mean body
  ratios <=1, files within cap, index <=2.5x, p50 and p95 <=1.05x per
  protocol and mix, and >=10% body savings in both mixes on two or more
  distinct standard-budget data sets. This qualifies for further trials
  only. Report unguarded results, regressions and build costs too.
- Time stock and raw expected policy even on fallback, using #136
  warmed loopback H1/H2, 80 ms and 10 Mbps, 25 draws per mix at
  12i+(i mod 2), two opposite passes. Use stock times for fallback.
  Separately time hard cap vs completing on the first 25 draws per
  setting where either adaptive rule reopens, same protocols and passes.
  Report subsets by trigger. Claim evidence of expected-policy latency
  benefit over hard cap only with at least 20 distinct triggered texts
  and lower paired total time on both protocols. No triggers means
  insufficient evidence. Do not mix targeted measurements into p95.
