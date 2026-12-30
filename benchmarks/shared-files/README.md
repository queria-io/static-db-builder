# Which short lists should get their own files?

[Issue #134](https://github.com/udus122/static-db-builder/issues/134)
follows the [auto decision](../partitioning/DECISION.md) and
[placement experiment](https://github.com/udus122/static-db-builder/pull/132).
Keep auto. The new allocation rule solves a restricted problem exactly,
but failed both improvement criteria in the [frozen plan](PLAN.md).
There is no evidence here for a universal cutoff at 32, 82 or any other row count.

## Decision under a file budget

Fix long lists, chunk boundaries and the hash of every short key. Allow
up to K extra files, each taking one key out of a shared file. Leave at
least one key per occupied bucket. Assume one cold whole-file lookup,
a common header and r bytes per row. For key i let d_i be its row count
and w_i a nonnegative, nondecreasing function of that count. Normalize
by total weight T > 0. We test w_i = d_i and w_i = 1. Neither requires logs.

In a bucket with remaining row sum S and weight sum W, moving i saves

    r [w_i (S - d_i) + d_i (W - w_i)] / T

expected bytes per lookup. The first term benefits i. The second benefits
its neighbors. For example, with weights equal to row counts, removing a
40-row key next to 30 rows scores 2,400 before scaling. Removing an
80-row key next to one row scores 160. A row threshold alone picks the
wrong key when only one slot is available.

Each pair left together costs w_i d_j + w_j d_i before scaling. Replacing
a remaining large key with a smaller extracted key cannot increase any
pair cost. Thus for any fixed extraction count in a bucket, remove its
largest keys first. Successive gains decrease weakly because both the
chosen key and its set of partners shrink. Taking the K highest gains
across buckets, breaking ties in prefix order, is feasible and attains
the upper bound obtained by ignoring prefix constraints. [Code](allocate.mjs)
takes O(n log n) comparisons and O(n) space. [Tests](allocate.test.mjs)
compare every budget with subset enumeration on small instances.

With an extra charge of λ expected bytes per lookup per new file, stop
when the next saving is at most λ. For a common nonlinear cost M(k),
maximize cumulative savings minus M(k) over every prefix including zero.
This is exact only if the charge depends solely on k. Actual compressed
dictionaries can depend on *which* keys move. Allowing arbitrary regrouping
also changes the problem. See the [literature and bounds](literature.md).

## Results

Each corpus has 40,000 rows and 300 distinct searches per mix. Percentages
compare summed response bodies with auto, equivalently the change in
mean bytes. Each pair is typing / lookup. The worst column uses the
largest cumulative byte ratio through any page, across both mixes.
The weighted rule added 512 files in each corpus.

| Corpus | Files before → after | First 20 | All pages | Worst change | First 20 vs 512 largest by df |
| --- | ---: | ---: | ---: | ---: | ---: |
| Japan Post | 1,800 → 2,312 | −6.12 / −2.93 | −5.83 / −2.90 | +1.92 | −0.46 / +0.09 |
| Japanese Wikipedia | 791 → 1,303 | −9.86 / −5.02 | −9.84 / −5.01 | +1.36 | −0.70 / +0.18 |
| GeoNames | 1,103 → 1,615 | −1.81 / −3.24 | −1.59 / −3.17 | +4.40 | +0.12 / +0.10 |
| Gutenberg | 13,272 → 13,784 | −0.87 / −0.92 | −0.33 / −0.62 | −0.03 | −0.01 / 0.00 |

Only Wikipedia cleared 5% on both mixes against auto. No corpus cleared
2% on both against the same budget ranked by df. All builds fit the
output limits. No cumulative page required extra GETs. The uniform
variant also stayed within one percentage point of df on first-page
savings. These generated searches exclude previously sampled strings
as specified in the plan. They are development data, with no claim of
significance or representative user traffic.

### Why more files can cost less

The two fixed thresholds spend different budgets. First-page changes
against auto, with total file counts in parentheses:

| Corpus | Above 32 | Above 82 |
| --- | ---: | ---: |
| Japan Post | −9.44 / −4.02 (3,581) | −6.24 / −3.04 (2,341) |
| Japanese Wikipedia | −14.56 / −7.52 (2,110) | −9.16 / −4.99 (1,284) |
| GeoNames | −1.85 / −3.27 (1,605) | +3.41 / +2.57 (1,379) |
| Gutenberg | −1.09 / −1.15 (13,506) | −0.61 / −0.66 (13,347) |

For GeoNames typing, 82 saved 242,861 posting bytes but added 426,483
dictionary bytes. At 32 the same quantities were 265,238 and 165,558.
The worst page at 82 grew 10.98%. Gutenberg at 32 saved 166,647
dictionary bytes and only 9,724 posting bytes on typing. Even the sign
of the metadata change varies. This accounting does not identify the
codec mechanism.

Next, measure actual encoded dictionary shards and changed posting files
together at several budgets including zero. For each query q compute
the net saving B(q) across all touched files. A candidate does at least as well as auto
for every distribution over a specified finite query set exactly when
min B(q) ≥ 0 (weak dominance), since a distribution can concentrate on
any one loss. The measured regressions rule this out for weighted on
three corpora. Test a new selection rule on fresh data before adoption.

## Reproduction

Use Node 24.8.0, npm ci and npm run build. Download the three
[partitioning inputs](../README.md#partitioning-study) and add
[Japan Post UTF-8 addresses](https://www.post.japanpost.jp/service/search/zipcode/download/utf/zip/utf_ken_all.zip).
Inputs can change. Check row and query digests in [results](results).
Run from the repository root with a fresh output directory.

```sh
unzip -p utf_ken_all.zip '*.csv' > benchmarks/partitioning/data/postal.csv
mkdir output134
for name in postal jawiki geonames gutenberg; do
  node benchmarks/shared-files/run.mjs "$name" "output134/$name.json"
  node benchmarks/shared-files/run.mjs "$name" "output134/$name-http.json" --http
done
node benchmarks/shared-files/check.mjs output134
node --test benchmarks/shared-files/allocate.test.mjs
```

[check.mjs](check.mjs) without arguments verifies the checked-in reports.
Columns are corpus, mode, files, first and full percentage changes in mix
order, worst percentage change, and maximum extra reads floored at zero.
The [build hook](preload.mjs) instruments a child process only and requires
the compiled writer layout used here. Build timings include instrumentation
and concurrent runs. The generated client checks IDs and order against a scan
through the last page. The second pass serves actual files on loopback
HTTP/1.1, with one temporary URL per read, no HTTP cache and no added delay.
Both passes agree on the recorded byte and request aggregates, file counts
and index sizes. This checks body transfer and decoding, excluding headers,
public-network latency, CDN caching and separate decode timing.
