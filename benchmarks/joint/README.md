# Integrated file sizing and adaptive dictionary reads

[Issue #134](https://github.com/udus122/static-db-builder/issues/134).
This is a research prototype. The [pre-measurement plan](PLAN.md)
defines the decision and the comparison groups. These corpora were used
in earlier work. No product code or defaults change.

See the [independent HTTP holdout](holdout/README.md) for the follow-up.

## Decision

Advance the frozen policy to an independent holdout. Keep stock auto.
The policy retained stock in five of ten settings. Three of six small
corpora saved at least 10% in both mixes. All selected layouts fit the
file and index limits. No selected mix increased mean first-page bytes.
The largest selected p95 ratio was 1.037 on PyPI typing over H2.
Fallback reuses stock observations and has ratio 1 by construction.
There is no evidence of a general win over #138.

The table gives total first-page body bytes divided by stock for
typing / lookup, each over 300 draws. The last columns show the raw
joint counts above 1.10 times stock and the largest individual ratio
across both mixes. The scale rows use German titles and list rows
and file cap.

| Input | #138 | Raw joint | Selected | Over 10% | Max |
| --- | --- | --- | --- | --- | --- |
| Japanese addresses | .412 / .366 | .867 / .685 | stock | 97 / 68 | 1.78 |
| Chinese Wikipedia | .268 / .235 | .602 / .457 | stock | 7 / 2 | 1.61 |
| German Wikipedia | .613 / .631 | .761 / .830 | joint | 2 / 4 | 1.49 |
| Tate | .789 / .797 | .810 / .819 | joint | 60 / 62 | 1.80 |
| PyPI | .873 / .941 | .947 / .886 | joint | 71 / 33 | 1.43 |
| National Gallery of Art | .828 / .777 | .848 / .784 | joint | 127 / 70 | 1.93 |
| 100k / 20k | .708 / .704 | .872 / .864 | joint | 10 / 6 | 1.38 |
| 100k / 2k | .934 / .987 | .941 / .952 | stock | 2 / 9 | 2.25 |
| 1M / 20k | .636 / .607 | .955 / .965 | stock | 0 / 2 | 1.41 |
| 1M / 2k | 1.747 / 1.888 | .977 / .983 | stock | 4 / 9 | 4.88 |

The guard avoids #138's tight-budget loss at 1M. Calibration lookup
bytes rose 1.19% for raw joint there. With 20k slots, lookup J rose
1.90% on H1 and 5.66% on H2 in calibration. The fallback gives up
substantial possible savings from #138. At 100k / 2k, H1 lookup J rose
0.65%. PyPI lookup losses above 10% fell from 112 to 33 of 300
compared with #138. On NGA, 127 of 300 typing searches still lost
over 10% despite the mean gain.

The HTTP columns give the worst raw joint / stock ratios over both
mixes and protocols at each nearest-rank percentile. Each cell has
50 observations. The build columns show stock → raw joint for one
local run. The planner pays for both builds plus calibration.

| Input | Files | Build seconds | Worst p50 | Worst p95 |
| --- | --- | --- | --- | --- |
| Japanese addresses | 1441 → 33694 | 2.35 → 23.23 | 1.015 | .992 |
| Chinese Wikipedia | 716 → 51743 | .82 → 62.30 | .972 | .993 |
| German Wikipedia | 3440 → 2325 | 3.27 → 4.09 | .990 | .974 |
| Tate | 9441 → 3682 | 8.77 → 3.38 | .958 | .822 |
| PyPI | 545 → 522 | .67 → .80 | 1.000 | 1.037 |
| NGA | 6638 → 2073 | 7.49 → 2.52 | .802 | .764 |
| 100k / 20k | 8543 → 4357 | 6.42 → 3.44 | — | — |
| 100k / 2k | 1004 → 1008 | 10.26 → 2.31 | — | — |
| 1M / 20k | 8628 → 8636 | 38.28 → 45.57 | — | — |
| 1M / 2k | 1008 → 1016 | 22.27 → 21.55 | — | — |

Ordered IDs matched scans on 24,000 local first pages across four
variants and 2,400 timed HTTP first pages across two. All pages were
checked on 121 draws per variant, including NGA lookup 229.

## Exploratory controls outside the decision

- On the same joint NGA index, reopening the dictionary cut lookup
  229 from 103,101 bytes and 11 GETs to 23,661 bytes and 9 GETs.
  On the #138 index it cut 99,653 to 21,935 bytes at 11 GETs.
  Only 3 of 17 joint lookup reopenings saved bytes, saving 106,637
  net across the mix. On German Wikipedia none of 16 reopenings saved
  bytes across both mixes, costing 49,402 extra. These comparisons
  measured local reads. A potential extra wave does not establish
  expected savings. A follow-up should estimate the chance of
  actually skipping a posting wave.
- Minimizing read cost alone chose 65,536 logical dictionary buckets
  for addresses and Chinese Wikipedia. Empty buckets do not need
  files. The indexes grew to 3.38 and 5.44 times stock. After seeing
  this, we limited the search to the #137 header-equivalent target.
  At 256 and 512 buckets, the indexes were 1.63 and 1.68 times stock
  with 6,245 and 5,242 files. Body ratios were .412 / .366 and
  .268 / .235. Neither run included HTTP timing. Freeze a new plan
  before testing this change on new data.

## What is optimized

1. [#138](https://github.com/udus122/static-db-builder/pull/138)
   prices a round trip as D = 100,000 bytes at 80 ms and 10 Mbps.
   For a sequence of dependent groups of concurrent requests, the score
   J is response body bytes plus 300 bytes per request and D times
   the sum of ceil(requests in group / concurrent capacity).
   The capacity is 6 for H1 and 32 for H2 here. This is an estimate.
2. [#139](https://github.com/udus122/static-db-builder/pull/139)
   motivates optimizing dictionary occupancy for multiple query keys.
   Use k uniform on 1 through min(8, N) for N distinct dictionary rows.
   If the first k keys touch r of B files, the next key hits a new file
   with probability (B-r)/B. Conditional expected rows fetched are
   k + (N-k)r/B. Charge those rows, r file headers and the H1 request
   and round cost. Choose the power of two minimizing expected J
   within the available slots, breaking ties toward fewer files.
   [Tests](model.test.mjs) enumerate small assignments independently.
3. Start with the #138 long-list and shared-file targets. If the shared
   and dedicated files at excess 1 do not fit, restore the stock shared
   bucket count and promotion threshold for that chunk length. The
   writer limits overrides separately. A nonpositive probe falls back
   to the corresponding stock target. The [#136 checks](../sizing-validation/TRIPS.md)
   motivate checking the actual output after allocation.
4. At read time, first look up the six files covering the most query
   keys, breaking ties by file number. Stop on a known missing key.
   Let L be the number of posting chunks for the rarest observed key,
   and F the number of deferred dictionary files. If F is positive,
   request those files when ceil(F/6) <= ceil(log2(L+1)) - 1.
   A complete scan with doubling windows starts with one chunk and can
   cover 2^w - 1 chunks in w waves before the client concurrency cap.
   This heuristic compares possible additional posting waves with the
   cost of completing the dictionary. It uses the same decision on H2.
   It does not predict early stopping or filter pruning.
5. Before evaluation, compare the stock and candidate files on 60
   generated searches per mix, with evaluation strings excluded.
   Choose a single layout for the whole corpus using [the guard](guard.mjs).
   Both means for bytes and both protocol scores must stay within stock
   in each mix. Require a strict H1 improvement in at least one mix,
   the file cap and at most 2.5 times the stock index size. Otherwise
   retain stock. This test builds both indexes and reads calibration
   queries. It does not establish the cost of a production planner.

The occupancy subproblem is exact only under the stated distribution,
independent uniform hashing, present keys, equal row cost and complete
dictionary lookup. The reader sometimes reads fewer keys and may split
lookup into two rounds. Compression, the query mix and key frequencies
can differ from the model. The combined policy is a heuristic. There
is no universal guarantee for a query or a workload.

## Correctness and isolation

Every true substring match contains every selected pair. A partial
lookup can increase the candidate set but the client still checks
the entire normalized text and filters. A missing requested key
proves there are no matches. Deferred keys are counted separately
from absent keys. The final choice of pair precedes the first
posting read. The original cursor, ordering and matching logic run
unchanged thereafter. AsyncLocalStorage scopes policy and counters
to one search. The [reader](reader.mjs) uses a local pending list.

The pinned #138 builder is staged in an ignored directory. The baseline
uses no sizing hook. The six-file comparator uses #138 sizing with the
same ranking policy implemented in the query-local hook. Its missing-key
check also accounts for known empty buckets. The uncapped control reads
every dictionary key on the exact joint index. It isolates the combined
effect of limiting and reopening the dictionary. It does not isolate
adaptive reopening from a hard cap on the same index.

## Measurements and reproduction

The six smaller datasets use the #136 input loaders (including the NGA
loader from #138). German title scale samples use the same MD5 ordering.
The experiment uses Node 24.8.0, the built client and a fresh application
cache per search. Each mix reuses 300 generated evaluation draws.
The HTTP sample has 25 draws per mix, two timed passes reversing
layout order after warm-up. Each loopback server serializes body
transmission at 10 Mbps with an 80 ms request delay. H1 uses six
sockets, H2 uses one cleartext session with up to 32 streams. Timings
include manifest, decode and search. Protocols run sequentially per
dataset. Different servers and local builds shared the machine.
Tail estimates from repeated samples are noisy. No public network,
browser, TLS, CDN or real user log was measured.

An initial score calculation used infinite capacity and incorrectly
charged zero H2 rounds. The corrected calculation uses 32 and rejects
non-finite widths. Affected local comparisons were repeated. HTTP
measurements used actual requests for both layouts independently of
selection. They were retained only after matching inputs, query
digests, layouts, every first-page body length, GET totals and H1
scores. Thresholds did not change.

Read the [reports](results) with `node benchmarks/joint/summarize.mjs`.
The arrays of body bytes are ordered by draw. HTTP arrays contain
microseconds, first by pass, then mix, then the draw at index
12i + (i mod 2). The two ablation reports store [bytes, GETs,
extra dictionary rounds requested as a boolean count] for the hard
cap and adaptive policy on identical files.

For a fresh run use a clean checkout. Fetch the five #137 holdout
inputs from [the guide](../README.md) under benchmarks/partitioning/data.
From the root run:

```sh
npm ci
npm run build
git fetch origin pull/138/head
curl -fsSL https://raw.githubusercontent.com/NationalGalleryOfArt/opendata/main/data/objects.csv -o benchmarks/partitioning/data/nga-objects.csv
node benchmarks/sizing-validation/prepare138.mjs
cd benchmarks/joint
node prepare.mjs
node --test *.test.mjs
mkdir run
for name in pypi dewiki addresses zhwiki tate nga; do
  node --import ./reader.mjs run.mjs "$name" "run/$name.json"
done
for name in 100000-20000 100000-2000 1000000-20000 1000000-2000; do
  node --import ./reader.mjs run.mjs "$name" "run/$name.json"
done
for name in nga dewiki; do
  node --import ./reader.mjs ablate.mjs "$name" "run/$name-ablation.json"
done
for name in addresses zhwiki; do
  node --import ./reader.mjs run.mjs "$name" "run/$name-bounded.json" --local --bounded
done
node summarize.mjs run
```

Inputs may change. The summary checks row digests against the
[previous experiment](../sizing-validation/TRIPS.md) except for NGA.
The NGA row and query digests differ from that run. The comparison
uses the same current rows and draws for all variants and pins their
digests. Lookup 229 is the same draw position. Historical query
identity is unverified. The downloaded NGA CSV SHA-256 was
`620eed3deeba79473e9117d0e686795a4b6e2d7559c6d3cb21770ed6a839e0b7`. Use separate
processes to isolate the loader hooks.
