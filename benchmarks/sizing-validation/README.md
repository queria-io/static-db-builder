# Measuring the shared-file proposal over HTTP

This study compares [#137](../partitioning/SIZING.md) with the unchanged
auto setting for [#134](https://github.com/udus122/static-db-builder/issues/134).
The [plan](PLAN.md) predates the measurements. See also the earlier
[fixed-budget study](../shared-files/README.md).

See the [three-way replication](TRIPS.md) for the subsequent round-trip proposal.

## Decision

Keep the current default. The proposed layout cut mean first-page bytes
in all ten samples. It failed the 5% timing limit in two of twenty
protocol/mix comparisons, both German Wikipedia over HTTP/1.1.

| Dataset | Mix | Body ratio | Mean GETs | H1 p50 / p95 ratio | H2 p50 / p95 ratio |
| --- | --- | ---: | ---: | ---: | ---: |
| Japanese addresses | Typing | 0.358 | 3.96 → 4.00 | 0.960 / 0.916 | 0.955 / 0.902 |
| | Lookup | 0.360 | 4.40 → 4.40 | 0.971 / 0.907 | 0.972 / 0.910 |
| Chinese Wikipedia | Typing | 0.284 | 4.00 → 4.08 | 0.948 / 0.926 | 0.946 / 0.918 |
| | Lookup | 0.268 | 4.80 → 4.84 | 0.937 / 0.914 | 0.938 / 0.887 |
| German Wikipedia | Typing | 0.528 | 4.04 → 5.40 | 0.958 / 1.176 | 0.966 / 0.983 |
| | Lookup | 0.658 | 4.20 → 9.72 | 1.268 / 0.980 | 0.967 / 0.985 |
| Tate | Typing | 0.714 | 6.08 → 7.72 | 0.956 / 0.987 | 0.980 / 1.001 |
| | Lookup | 0.854 | 8.44 → 12.48 | 1.002 / 0.992 | 0.980 / 0.988 |
| PyPI | Typing | 0.783 | 3.00 → 4.00 | 0.989 / 0.977 | 0.989 / 0.980 |
| | Lookup | 0.966 | 2.92 → 4.96 | 0.993 / 1.006 | 0.990 / 0.997 |

Ratios divide candidate by auto. At six connections German lookup
p50 rose from 270.8 to 343.4 ms. Typing p95 rose from 364.0 to 427.9 ms.
On multiplexed HTTP/2 both fell. The dictionary went from 2 to 32
buckets. Mean lookup dictionary bytes fell from 14,789 to 8,146.
The largest mean synchronous Zstd time across these cells and layouts
was 1.29 ms. German lookup on H1 went from 0.51 to 0.55 ms. Extra
requests with limited concurrency are a more plausible explanation
for the delay than decompression.

Each corpus used the same row digest as #137. The 25 draws per mix
were reused across layouts and protocols. Two passes give 50 timings
per cell, not 50 independent queries. All 2,000 timed first pages matched
the scan. Elapsed time includes client creation and manifest reads.
Real files went over loopback with an 80 ms delay and serialized
10 Mbps response body service. Servers ran in parallel, each with
its own simulated link on the same machine. Disk caches and host load
can affect timings. Bodies exclude headers. Decompression measures
native synchronous Zstd only. There was no browser, public Internet,
CDN, TLS or production traffic. File counts differed slightly from
#137 on four candidates despite matching row hashes. The original
reports used Node 22.24.0. The cause of the differences is unverified.

## Does keeping the original dictionary help?

Exploratory follow-up. Rebuild each layout and check all 300 first
pages per mix locally. The last column keeps the auto dictionary
bucket count while retaining candidate posting sizing. Entries below
are total response bytes / GETs / queries above 1.10 times auto.

| Lookup | Auto | Candidate | Original dictionary count |
| --- | ---: | ---: | ---: |
| PyPI | 2,835,600 / 857 / 0 | 2,596,165 / 1,431 / 97 | 2,415,315 / 857 / 5 |
| German Wikipedia | 7,590,737 / 1,493 / 0 | 5,290,398 / 3,008 / 6 | 7,517,114 / 1,493 / 0 |

All 97 PyPI losses included a larger dictionary read. Holding the count
at one reduced the worst lookup ratio from 1.45 to 1.13. Even one
dictionary file changes size when posting locations change. German
Wikipedia lost most of its byte benefit at two dictionary files. The
next experiment should bound the number of simultaneous dictionary
requests and measure the added fixed bytes per touched shard before
choosing a count. Test on fresh inputs and compare both protocols.
No timing claim is made for the third layout.

## Scale

German Wikipedia titles sampled by the same ordering as #137. Each build
uses the bundled local host with a 20,000-file limit. First-page means
are bytes across ten generated searches per mix. The 20 IDs or fewer
returned by each search matched a scan in order.

| Rows | Files | Index MB | Typing bytes | Lookup bytes | Build seconds | Peak MiB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100,000 | 8,543 → 7,416 | 29.44 → 28.62 | 39,536 → 31,886 | 26,259 → 17,868 | 5.07 → 4.58 | 978 → 867 |
| 1,000,000 | 8,628 → 9,960 | 189.10 → 187.79 | 122,886 → 61,714 | 100,377 → 51,350 | 24.45 → 25.33 | 2,443 → 3,001 |

Both sizes pass the scale gate. At one million rows both builds chose
2,048 rows per chunk. Dictionary buckets grew from 8 to 64, and shared
posting buckets fell from 8,192 to 1,024. Build resources are single
observations. The million-row candidate overlapped with other activity.
These local reads say little about latency on a network.

### Additional stress test after the planned comparison

With exactly the same million rows and 20 queries, reduce the limit to
2,000 files. Both builds fit (1,008 → 1,039) and chose 16,384 rows per
chunk. The candidate shrank the shared posting bucket count from 512
to 32. **Mean bytes rose 1.97 times on typing and 2.40 times on lookup.**

| Mean per first page | Auto | Candidate |
| --- | ---: | ---: |
| Typing, all body bytes | 323,013 | 637,382 |
| Typing, dictionary | 17,839 | 5,266 |
| Lookup, all body bytes | 287,486 | 689,444 |
| Lookup, dictionary | 28,551 | 12,494 |

The extra bytes are outside the dictionary. A hard cap alone does not
protect against expensive shared reads. Compare the **final** layout
after applying the file limit with auto, including fallback assignments.
The small query sample shows a failure mode. It does not estimate how
often a production workload would encounter it.

## Limits of the prototype

[Four characterization tests](limits.test.mjs) exercise the merged
planner. A passing test here reproduces the limitation.

- Six lists of 50 rows under three slots can produce a plan for seven
  files. The planner exits on one shared bucket even when the planned
  dedicated files will not fit. A later threshold fits in two. The
  writer independently limits overrides, so this is a planning error,
  not evidence of excess files on disk.
- When even the long lists alone need more chunks than the available
  slots, increasing the threshold cannot suffice. Account for the keys
  left shared after the writer runs out of slots.
- With 110 one-row keys, H = 800 and r = 20, rounding to two buckets gives
  expected bytes of 1,910 against 820 alone, a ratio of 2.33. Use the
  rounded bound in #137, subject to its model and budget assumptions.
- Nonpositive fits can leave the loop without a finite stopping point.
  Reject invalid header and row estimates before planning, cap iterations
  and fall back to the existing writer when allocation is infeasible.
  Input byte counts in this test are synthetic.

## How to repeat

Use Node 24.8.0, npm ci and npm run build. Fetch the five
[holdout inputs](../README.md) into benchmarks/partitioning/data.
Run in this directory with a fresh output directory.

```sh
mkdir run
for n in 100000 1000000; do
  node scale.mjs "$n" "run/$n.json"
done
for name in addresses zhwiki dewiki tate pypi; do
  node http.mjs "$name" "run/$name.json" &
done
wait
for name in dewiki pypi; do
  node dictionary.mjs "$name" "run/$name-terms.json"
done
node scale.mjs 1000000 run/tight.json 2000
node summarize.mjs run
node --test limits.test.mjs
```

Run node summarize.mjs without arguments for the checked-in results.
Each HTTP row stores elapsed microseconds, body bytes, GET count,
dictionary bytes, native Zstd microseconds and native calls. Rows are
ordered by pass, then mix (typing, lookup), then query index as in the
plan. The summary checks that both passes and protocols read the same
bytes and request counts for each layout. Output includes both row
and query hashes. The sources can change.
