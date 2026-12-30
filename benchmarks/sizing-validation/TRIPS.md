# Three-way replication of round-trip sizing

Compare the stock auto, [#137](../partitioning/SIZING.md) and
[#138 at f5018a8](https://github.com/udus122/static-db-builder/blob/f5018a8510bf6ae5982188be9be60b578721eceb/benchmarks/partitioning/TRIPS.md).
The [plan](PLAN138.md) was committed before measurement. These are
previously studied corpora. The [reports](results138) call the three
layouts auto, candidate and trips respectively. No library code changes.

## Decision

Keep auto. #138 met both timing targets in every HTTP comparison.
It missed the body limit for PyPI lookup and failed the scale gate.
The reader cap can increase posting work when a skipped dictionary
file contains a highly selective key. The writer can also leave too
few shared buckets at a tight host limit. Address both before rollout.

## Measured first pages

Ratios against stock auto in the same run. Each pair is #137 / #138.
The HTTP cells use 25 draws per mix and two timed passes in opposite
orders. Position rotates by query. Body counts agree across protocols
and passes. All 3,000 timed pages matched the scan in ID and order.

| Corpus | Mix | Body bytes | H1 mean | H2 mean | H1 p95 | H2 p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Addresses | typing | 0.358 / 0.379 | 0.951 / 0.953 | 0.957 / 0.955 | 0.890 / 0.890 | 0.925 / 0.925 |
| Addresses | lookup | 0.360 / 0.386 | 0.948 / 0.951 | 0.947 / 0.950 | 0.913 / 0.917 | 0.908 / 0.912 |
| Chinese Wikipedia | typing | 0.284 / 0.283 | 0.944 / 0.937 | 0.947 / 0.945 | 0.917 / 0.915 | 0.925 / 0.914 |
| Chinese Wikipedia | lookup | 0.268 / 0.264 | 0.936 / 0.925 | 0.930 / 0.930 | 0.901 / 0.907 | 0.899 / 0.895 |
| German Wikipedia | typing | 0.528 / 0.572 | 1.001 / 0.905 | 0.969 / 0.904 | 1.195 / 0.968 | 0.983 / 0.967 |
| German Wikipedia | lookup | 0.658 / 0.560 | 1.191 / 0.944 | 0.973 / 0.946 | 0.974 / 0.792 | 0.976 / 0.795 |
| Tate | typing | 0.714 / 0.765 | 0.983 / 0.838 | 0.976 / 0.851 | 0.990 / 0.720 | 0.986 / 0.808 |
| Tate | lookup | 0.854 / 0.785 | 1.026 / 0.764 | 0.984 / 0.789 | 0.980 / 0.725 | 0.989 / 0.735 |
| PyPI | typing | 0.783 / 0.866 | 0.993 / 0.998 | 0.991 / 0.994 | 0.989 / 0.998 | 0.986 / 0.991 |
| PyPI | lookup | 0.966 / 1.027 | 0.995 / 0.971 | 0.996 / 0.970 | 1.000 / 0.761 | 0.998 / 0.755 |

German lookup H1 mean was 286 / 341 / 270 ms (auto / #137 / #138).
The mean GET count was 4.20 / 9.72 / 6.96. Tate lookup H1 fell from
455 to 347 ms with #138. The same layout did not beat #137 everywhere.
On PyPI lookup 11 of 25 searches exceeded auto bytes by over 10%.
The 2.7% mean increase is for this subsample. See the larger check below.

Each server delivered real files locally, with 80 ms delay and 10 Mbps
serialized body service. Warm HTTP/1.1 had six sockets, HTTP/2 one
cleartext session with 32 streams. Client caches started empty for every
draw. Time includes initialization and decoding. A mean below one
is descriptive, especially near parity. The 50 observations per cell
reuse draws, and the five servers and scale builds shared a machine.
No TLS, public network or CDN was measured. The protocol comparison
does not isolate all effects of browser scheduling.

## Additional first-page body check

Run every generated draw from #136 locally with the three layouts, 300
per mix, outside the timed sample. Each pair is typing / lookup. Losses
count draws reading over 10% more than auto. These results do not
replace the registered decision. All 9,000 pages matched the scan.

| Corpus | #137 ratio | #138 ratio | #137 losses | #138 losses |
| --- | ---: | ---: | ---: | ---: |
| Addresses | 0.382 / 0.349 | 0.412 / 0.366 | 0 / 0 | 0 / 0 |
| Chinese Wikipedia | 0.272 / 0.264 | 0.268 / 0.235 | 0 / 0 | 0 / 0 |
| German Wikipedia | 0.588 / 0.697 | 0.613 / 0.631 | 1 / 6 | 3 / 6 |
| Tate | 0.783 / 0.845 | 0.789 / 0.797 | 5 / 13 | 48 / 46 |
| PyPI | 0.798 / 0.916 | 0.873 / 0.941 | 30 / 97 | 81 / 112 |

The larger PyPI lookup sample reverses the direction of mean bytes
but still has 112 losses in 300. Aggregate savings can coexist with
frequent regressions. The timing sample is too small to estimate the
tail reliably for arbitrary workloads.

## File limits

Each cell gives the ratio of mean first-page body bytes to auto, typing /
lookup. Ten German Wikipedia draws per mix, in the same order for all
three layouts. These are local file reads. All counts fit the cap and
all index byte ratios stayed below 2.5. The read limit failed in three
of four size and budget combinations for #138.

| Rows | Cap | Actual files, auto / #137 / #138 | #137 bytes | #138 bytes | Chunk rows, auto / #137 / #138 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 100k | 20,000 | 8,543 / 7,416 / 4,381 | 0.806 / 0.680 | 0.758 / 0.632 | 256 / 256 / 512 |
| 100k | 2,000 | 1,004 / 898 / 898 | 1.063 / 1.336 | 1.057 / 1.304 | 2,048 / 2,048 / 2,048 |
| 1M | 20,000 | 8,628 / 9,960 / 9,960 | 0.502 / 0.512 | 0.582 / 1.640 | 2,048 / 2,048 / 2,048 |
| 1M | 2,000 | 1,008 / 1,039 / 1,039 | 1.973 / 2.398 | 2.068 / 2.099 | 16,384 / 16,384 / 16,384 |

At 1M the budget already forces larger chunks. The two proposals gave
the same chunk length, bucket counts, output bytes and number of files
at each limit. At 2,000 both use 32 shared posting buckets compared with
512 for auto. A file count that fits can still leave large shared reads.

### Sensitivity to the sample and the six-file cap

An additional 300 draws per mix on the same million rows gave the
following ratios. The last column reuses the #138 index and disables
only the dictionary cap. All 4,800 local pages matched a scan.

| Cap | Mix | #137 | #138 | #138 uncapped |
| ---: | --- | ---: | ---: | ---: |
| 20,000 | Typing | 0.532 | 0.636 | 0.532 |
| 20,000 | Lookup | 0.515 | 0.607 | 0.515 |
| 2,000 | Typing | 1.813 | 1.747 | 1.813 |
| 2,000 | Lookup | 1.988 | 1.888 | 1.988 |

At 20,000 the planned ten lookup draws gave 1.640, whereas all 300
gave 0.607. The original failure remains in the gate, but is weak
evidence for an average regression. The cap itself saved 4,420
dictionary bytes and 1.95 GETs per lookup while adding 20,964 total
bytes compared with uncapped on the larger sample.

At 2,000 the loss persists. On the same #138 files, capping the
dictionary saved 36,717 total bytes per lookup. The mean was still
694,431 bytes vs 367,831 for auto, with 155 of 300 lookups over 10%
worse. The cap alone cannot explain the tight-budget failure.

## National Gallery of Art outlier

The same 15,000 input rows as #138 gave a worst ratio of 6.392 vs the
reported 6.388. Node versions differed (24.8.0 here, 22.24.0 there).
The small numerical difference is unexplained. The worst draw was lookup
index 229, zero-based, a zero-hit search. The reported candidate
counts below are frequencies of the rarest visible two-character term.
All five local variants matched the scan on all 600 first pages.

| Layout | Pairs visible | Candidates | Dictionary bytes | Posting bytes | Total bytes | GETs | H1 / H2 mean ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Auto | 11 | 14 | 7,998 | 4,869 | 15,591 | 3 | 260 / 260 |
| #137 | 11 | 14 | 10,393 | 9,140 | 21,857 | 11 | 341 / 265 |
| #137 with cap | 8 | 895 | 6,927 | 128,935 | 138,186 | 21 | — |
| #138 | 8 | 895 | 6,901 | 90,325 | 99,652 | 11 | 494 / 494 |
| #138 without cap | 11 | 14 | 10,367 | 9,140 | 21,933 | 11 | 342 / 265 |

Timing is a separate exploratory replay of this one draw, four timed
reads per protocol and layout after warm-up with rotating order.
On #138 the cap selects six of nine dictionary files by how many
query pairs they contain. It discards the file containing the rarest
pair. Saving 3,466 dictionary bytes costs 81,185 extra posting bytes.
Three avoided dictionary requests become three additional posting reads.
Larger blocks partly mitigate the loss compared with capped #137.

Removing the cap reduced the worst ratio across 300 lookup searches
from 6.392 to 1.895 but increased the count with losses above 10%
from 65 to 70. Unlimited fan-out is not a universal fix either.

## Next test

Evaluate two decisions separately. At build time compare the final
budget-constrained routing with auto after assigning dedicated files.
At query time compare the cost of a second dictionary round with
continuing a long candidate scan. A possible trigger is exhausting
the first posting file without filling the page. Reusing the cursor
after changing the chosen pair needs a correctness check for ordering
and duplicates. This follow-up is untested.

## Reproduction

The summary runs without downloads: from this directory run
`node summarize138.mjs`. The output includes build counts, bytes,
mean, nearest-rank p50 and p95, native Zstd time and per-cell failures.
For a fresh run use Node 24.8.0 and the repository root. Use a clean
checkout with no previous .sdb/v138 folder. Fetch the five holdout
inputs as in [the benchmark guide](../README.md), then run:

```sh
npm ci
npm run build
git fetch origin pull/138/head
curl -fsSL https://raw.githubusercontent.com/NationalGalleryOfArt/opendata/main/data/objects.csv -o benchmarks/partitioning/data/nga-objects.csv
node benchmarks/sizing-validation/prepare138.mjs
cd benchmarks/sizing-validation
mkdir run138
cap=../../.sdb/v138/benchmarks/partitioning/capped.mjs
for name in addresses zhwiki dewiki tate pypi; do
  node --import "$cap" http.mjs "$name" "run138/$name.json" &
done
wait
for size in 100000 1000000; do
  for limit in 20000 2000; do
    node --import "$cap" scale.mjs "$size" "run138/$size-$limit.json" "$limit"
  done
done
node --import "$cap" nga.mjs run138/nga.json
node --import "$cap" nga-http.mjs run138
for limit in 20000 2000; do
  node --import "$cap" scale.mjs 1000000 "run138/full-$limit.json" "$limit" --all
done
for name in addresses zhwiki dewiki tate pypi; do
  node --import "$cap" all138.mjs "$name" "run138/$name-all.json"
done
node summarize138.mjs run138
```

The preparation step reads only the pinned Git objects and links local
dependencies under .sdb/v138. It exposes the #136 host cap and timeout
options on the snapshot build wrapper. The sizing and reader hooks are
unchanged. Run each benchmark in its own process, as cap state is global.
The two original modes run without a cap. Queries are serial within
each process. Source data can change. The summary checks input and
query digests against the earlier HTTP run and rejects drift.
