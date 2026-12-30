# Choosing a layout when the reader may stop

Keep auto as the default recommendation for an unknown workload.
Use two separate design choices in an advisor: which lists deserve a
file of their own, and where to cut a long list. Changing both at once
made the earlier address result easy to misinterpret.

For the postal sample, four queries accounted for 47,836 of the 66,966
bytes saved by the earlier variable rule on the first 20 results.
Those lists were small enough to fit in a single auto chunk, yet large
enough to qualify for dedicated files under the variable rule.
Changing placement alone, with auto cuts, saved 41,404 bytes across
the 12 queries. This is evidence that file sharing matters. It does
not assign a causal percentage to partitioning, because the two
decisions interact.

## Research map

We followed primary papers and implementation reports on four adjacent
problems, checking what is being minimized, what information is available
and which guarantees survive the change of objective. This is a targeted
review, not a systematic census or a claim that the proposed algorithm
is new.

| Question | Evidence and implication |
| --- | --- |
| What does minimizing encoded bits buy? | [Partitioned Elias–Fano, Variable-Byte and external memory](../literature.md). Their compression guarantees need a different proof for page traffic. |
| Can a block be skipped or reused? | [Inverted lists, next-page retrieval, gram selection and production search](retrieval.md). Exact verification, routing and cursor state constrain which data can be avoided. |
| What actually moves over the network? | [Physical design, compression, object storage and caching](systems.md). Cost shared buckets and concurrent requests after planning. |
| What if the workload changes? | [Inspection scheduling, online bidding and robust database design](uncertainty.md). Bound a declared set of scenarios, then check the assumptions. |
| Can we solve a useful restricted case? | [Proof, list batching analogy and counterexamples](minimax.md). Bound the worst prefix ratio for a fixed number of chunks, including first-page read windows. |

## Decision procedure

1. Require the same ordered IDs and cursor behavior as a scan. Reject
   infeasible builds. Charge dictionary, manifest, unused speculative
   bytes and the actual number of files. Keep the incumbent available.
2. If queries are known, collect candidate ranks of verified hits,
   not only hit counts. Optimize expected work with the [additive
   oracle](../model.md) only when costs are independent. Otherwise
   replay the full reader with its cursor and cache. For a new index
   without traces, the [minimax proposal](minimax.md) generates cuts
   without a hit-rate prior. It does not determine query popularity.
3. Separately consider moving lists out of shared files. Use expected
   marginal savings below and retain both layouts when the sign depends
   on uncertain frequencies. Measure the resulting physical builds.
4. [The exploratory selector](compare.mjs) checks each sampled query,
   page limit and possible final page. It requires cumulative bytes,
   requests and local read rounds each to stay within 1.10 times auto.
   Among candidates under 5,000 files and 64 MiB that pass, minimize
   mean first-page bytes with equal weight on both limits and all
   queries. Ties with auto keep auto. The factor is a policy choice.
   Use 1 for a no-regression rule. The selector assumes correctness was
   checked before it receives the reports.
5. If the inequalities hold componentwise, multiplying by any common
   nonnegative prices and scenario weights and summing preserves them.
   Thus the guard also covers any mixture of the observed stopping
   pages, without assuming independent continuation. It does not cover
   unseen queries, changes to the prices between layouts, cache states,
   CPU time, or measured wall latency. Use the independent adoption
   criteria before considering a default change. No candidate earned
   that change here.

The selector takes the same inputs on all corpora. It chose the
placement-only candidate for addresses, airports and TypeScript, and
kept auto for the novel. This is an in-sample decision. With a strict
factor of 1 it keeps auto on all four. The experiment used a threshold
of 32 to isolate a previous choice. It is not a proposed universal
cutoff.

### When is a dedicated file worth one more slot?

Consider a cold single-list query. The reader needs either key i or
another key in the same shared bucket, with unconditional probabilities
p and q. The shared file costs S bytes. Moving i out leaves R bytes
and creates a dedicated file of D bytes. Let M be the expected increase
in other transferred bytes across all queries, including any larger
dictionary, and let λ be a chosen payload-equivalent charge for a
scarce extra file. With unchanged routing elsewhere, the net saving is

    p(S-D) + q(S-R) - M - λ.

Each affected query still makes one data request. The first term
benefits lookups for i. The second benefits other keys left behind.
The third can hurt even queries that never touch the bucket. This
explains why document frequency alone is insufficient. If the sign is
positive throughout a plausible polytope of weights, moving i is
justified under this model. With fixed costs the expression is affine,
so test the vertices. With no frequency information, unrelated queries
may dominate and invalidate the gain. A slot price cannot enforce a
hard cap by itself.

If many lists compete within one bucket, estimate each admissible
subset's recompressed remainder and total access cost. Retain the
cheapest option per file count for each independent bucket. Combine
the tables with [the budget allocator](../oracle.mjs). Exact enumeration
is exponential in bucket size. For large buckets, screen by marginal
savings and verify a shortlist. This is a heuristic. Rehashing, shared
metadata, simultaneous demand for multiple keys, and cache reuse
require joint replay. This subset allocator is a design proposal.
The experiment below tests one placement contrast only.

## What happened in real files?

The [protocol and amendments](protocol.md) distinguish the predeclared
test from the exploratory follow-ups. The new prose sample had only
430 eligible bigrams. The requested rank 450 did not exist. The original
test stopped before any prose search. The supplementary run clipped
that rank to 430. There is no successful fresh confirmatory holdout.
All claims below are exploratory.

The reader and output order stayed unchanged. The [experimental builder](builder.mjs)
uses Node load hooks in isolated processes. It estimates H and c from
two Zstd Parquet samples of 32 and 256 rows in the auto sampling order.
It uses one fit per index. No fit fell back. Long tokens with equal
document frequency receive the same endpoints. Real compression can
depend on the token and its local rows. Generated layouts are research
fixtures only.

| Layout | Cuts | Dedicated-file eligibility, subject to slots |
| --- | --- | --- |
| auto | Existing auto size B | df > B |
| 64 | Every 64 | df > 64 |
| variable | First 32, then 256 | df > 32 |
| minimax | Worst sequential prefix, same chunk count as auto | df > B |
| windows | Worst first-page window prefix, same chunk count as auto | df > B |
| dedicated | Unchanged auto cuts | df > 32 |
| combined | Window proposal | df > 32 |

For example, the postal query 京都 had 869 candidates. Auto ends at
256, 512, 768, 869. The window proposal ends at 114, 219, 324, 869.
The initial read can stop at 114. If the page still needs data, the
reader issues both middle files together. The effective second stopping
point on that page is 324. It can start a later page with a different
window. This is why the first-page guarantee stops at the page boundary.

### First-page payload versus risk

Means below pool 12 terms and both limits. Worst is the maximum
cumulative byte ratio to auto over individual query/page combinations.
See [all ratios including requests and rounds](risk.csv).

| Sample | Auto B/query | Windows B/query | Worst windows | Dedicated B/query | Worst dedicated | Files auto → dedicated |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Addresses | 25,305 | 24,389 | 1.354 | 21,854 | 1.029 | 213 → 630 |
| Airports | 13,564 | 12,757 | 1.453 | 13,252 | 1.005 | 1,026 → 1,248 |
| TypeScript | 12,162 | 11,425 | 1.694 | 11,535 | 1.021 | 697 → 959 |
| Prose | 12,786 | 11,579 | 1.516 | 13,204 | 1.055 | 1,713 → 1,844 |

- The window proposal improved mean first-20 payload on all four
  samples. For TypeScript, page 19 of ing at limit 20 nevertheless
  cost 25,478 cumulative bytes versus 15,037. The extra files were
  charged before the user could decide to continue. Equal logical
  chunk counts also did not ensure equal physical file counts. The
  TypeScript window build used 761 files versus 697.
- Postal placement alone saved 44,130 bytes over the four middle
  queries at limit 20. Seven longer queries paid 3,459 extra bytes
  with unchanged posting payload. The remaining short query saved
  733 bytes. Full traversal averaged 25,455 versus 28,906 bytes.
  The combined candidate saved more on average on page one but its
  worst cumulative byte ratio was 1.371.
- Prose contained no sampled routed list in the middle group. With
  dedicated placement the first 20 cost 5,016 extra bytes summed over
  12 queries, all outside posting transfers. This is a negative control
  for the temptation to dedicate more files everywhere.
- For airports, the measured first-20 variable mean was 10.773 ms
  versus 1.332 ms in the [previous replication](../http/airports.csv)
  at identical mean bytes. The cause was not isolated. Builds ran in
  different processes and phases. Do not treat timing rankings as stable.

### Does the choice transfer to other queries?

We froze the four selected layouts in f0f23b2 before testing
[disjoint query strings](validation.csv). Each corpus supplied 12 more
queries at previously unused ranks. We retained both page sizes.
The last column is the largest cumulative byte regression on any
tested page. No HTTP request count or local round count increased.

| Corpus | Frozen choice | Auto first B/query | Selected first B/query | Saving | Largest regression |
| --- | --- | ---: | ---: | ---: | ---: |
| Postal | dedicated | 27,664 | 21,437 | 22.5% | 2.70% |
| Airports | dedicated | 14,191 | 13,751 | 3.1% | 0.56% |
| TypeScript | dedicated | 13,477 | 10,668 | 20.8% | 2.08% |
| Prose | auto | 13,938 | 13,938 | 0% | 0% |

All tested choices stayed within the 10% guard. The prose row reuses
one run and tests no change. The seven additional builds made 3,672
GETs across 504 HTTP traversals. A different string can still route
to a previously seen bigram or bucket. This tests transfer to other
strings under the same sampling process. It cannot certify arbitrary
lists, other corpora or future query traffic. In particular, a mean
saving on pooled limits is insufficient to pass the original separate
first-20 and first-50 adoption requirements.

### Audit and reproduce

Before disjoint validation there were 28 completed builds, 672 local traversals and 2,016 loopback
HTTP traversals. The latter made 22,320 GETs. All completed traversals
matched the ordered scan. Every HTTP page matched local payload and
request counts. No new CDN benchmark was run. For definitions and
download commands use the [HTTP replication](../http/README.md).
The error column still tests the equal-chunk sequential predictor,
not the minimax certificate. Ratios are relative to the best feasible
of the seven variants, except risk.csv which uses auto.

| Corpus | Measurements | Build and HTTP totals |
| --- | --- | --- |
| Postal | [queries](postal.csv) | [build](postal-build.csv) |
| Airports | [queries](airports.csv) | [build](airports-build.csv) |
| TypeScript | [queries](control.csv) | [build](control-build.csv) |
| Prose | [queries](prose.csv) | [build](prose-build.csv) |

Use the previous CSV downloads in a fresh directory r. Node 24.8.0,
Darwin arm64, same input digests as the replication. Use
[Project Gutenberg #1342](https://www.gutenberg.org/ebooks/1342)
for the additional input. Its SHA-256 was
`db9ada266958b1876bb95abedc2e9531813daafcb2ff9c6cf1218d1bfe856883`
and the sampled CSV digest was
`6419c5c0f95bc63538070ca58f2aa5d798d074191e6466b0cc560de153040b9d`.
Queries were th, an, to, et, gl, xy, ing, ion, tio, him, hey and mat.

After npm ci --ignore-scripts and npm run build, set r to the directory
containing postal.csv and airports.csv. These commands replay the final
exploratory comparison in one pass. The original run added the window
and placement arms later. The four-arm study mode preserves the original
missing-rank check on prose.

```sh
d=benchmarks/partitioning
node --test "$d/"*.test.mjs "$d/research/"*.test.mjs
curl -fsSL https://www.gutenberg.org/cache/epub/1342/pg1342.txt -o "$r/prose.txt"
for n in postal airports control prose; do
  input="$r/$n.csv"
  if [ "$n" = prose ]; then input="$r/prose.txt"; fi
  node "$d/run.mjs" "$r/$n" "$n" "$input" explore
  node "$d/report.mjs" "$r/$n"
  node "$d/report.mjs" "$r/$n" build
done
node "$d/research/compare.mjs" "$r/postal" "$r/airports" "$r/control" "$r/prose"
node "$d/research/validate.mjs" "$r"
```

The control ignores the input path. The loader expects the compiled
#130 source fragments and fails on a mismatch. Do not use it for
filters, deployment or production builds.
