# Choosing a posting size for paginated substring search

See the [research review, new algorithms and placement controls](research/README.md),
the [HTTP replication on addresses and airports](http/README.md)
and the [public HTTPS check](wan.md) for additional measurements.

Keep the current `postingRows: "auto"` rule when the workload is unknown.
None of the alternatives passed the [predeclared test](protocol.md) on
this holdout. This is a decision about replacing a heuristic, with no
change to the default or the file format.

For a known workload, measure the page limit, how often users continue,
and where verified hits occur in candidate order before choosing a size.
For example, fixed 64 saved 22.3% over auto for the first 20 results
but only 6.3% for the first 50. It increased full traversal bytes by
53.1%. On the slower modeled link, even the first 20 took an estimated
267 ms versus 249 ms because some searches needed extra rounds.

See [prior work](literature.md) and [the cost model](model.md) for the
conditions under which a single size can compete, counterexamples and
the small-instance oracle.

## Held-out results

Mean local file payload in bytes per query, including the manifest.
Full traversal produced the same byte totals at both limits. Auto chose
256. Its manifest was 74 bytes larger than the fixed 256 manifest.

| Layout | First 20 | First 50 | Full | Files |
| --- | ---: | ---: | ---: | ---: |
| Omitted | 56,343 | 56,343 | 56,343 | 66 |
| Auto | 11,657 | 12,667 | 29,232 | 697 |
| 64 | 9,062 | 11,869 | 44,766 | 2,682 |
| 512 | 16,688 | 16,688 | 28,086 | 343 |
| Per token | 10,994 | 14,193 | 36,852 | 2,781 |
| Variable | 11,505 | 16,423 | 29,150 | 1,361 |

- Fixed 64 won first-page bytes at both limits. Fixed 512 won full
  bytes. With a 50% chance of continuing after each page, 64 won for
  20 and 256 for 50. Fixed 32 exceeded the 5,000-file cap by 315.
- A short first block has a cost. With 50 results per page, a list
  with more than 50 matches must go beyond 32 candidates, and the
  next window can bring in two more blocks of up to 256. The variable
  rule used 29.7% more first-page bytes than auto at this limit.
- The equal-cost sequential approximation missed by 10.2% and 13.8%
  for auto's first pages at 20 and 50. The variable rule missed by
  23.4% at 20. Full traversal error is zero by construction. The
  approximation uses measured totals and exact ranks, so even these
  errors omit uncertainty in predicting compression and selectivity.
- Each of 264 traversals matched the scan in ID and order, including
  the last page. The queries were er, re, st, oc, pa, wr, ing, ope,
  ere, tps, nod and sin. One declaration file and a frequency-ranked
  mix cannot establish performance for other languages or workloads.
  These two experimental policies do not exhaust adaptive layouts.
  Reconsider a change only after a candidate meets the thresholds
  on fresh data and an independent replication.

[All 66 workloads](results.csv) give means per query. Ratios divide by
the best feasible mean in the same workload. Error is absolute byte
error summed over queries divided by total actual bytes, in percent.
Times are milliseconds. Local includes file I/O and client work from
creation through each page, including benchmark bookkeeping between
pages. Fast and slow are link estimates from overlapping local reads,
with no HTTP measurements. Median and nearest-rank p95 summarize
12 query expectations, so p95 is the largest. Client caches start
empty but OS caches may be warm. [Build measurements](build.csv)
include the manifest in output size. RSS covers the whole process.
Single-run timings and memory are descriptive only.

## Reproduce

Use Node 24 from the repository root and a new output directory.
The recorded run used Node 24.8.0 on Darwin arm64, TypeScript 5.9.3
and the engine at 559021e. The input CSV SHA-256 was
`dc8eb7c4675d9073930fa7abf9f7b815018c192dc0c12857f339a86738497862`.

```sh
npm ci --ignore-scripts
npm run build
d=benchmarks/partitioning
node --test "$d/oracle.test.mjs"
mkdir -p .sdb
node "$d/run.mjs" .sdb/partition-study
node "$d/report.mjs" .sdb/partition-study build
node "$d/report.mjs" .sdb/partition-study
```

The runner stores cumulative
page observations in one JSON file per layout. It uses a temporary build
per child process. For token and variable only, [the loader](layouts.mjs)
substitutes chunk arithmetic in memory in the compiled builder, planner
and reader. It checks the expected source fragments and requires the
same reader to consume those files. The experimental files must never
be published. A synthetic smoke test corrected the posting path matcher
to `/rare/` before the holdout. There were no holdout retries.
