# Bounded dictionary sizing and the value of a second lookup

Follow-up to [the integrated experiment](../README.md). The
[protocol](PLAN.md) was committed before measuring the new inputs.
This benchmark uses the real writer and client with research-only
hooks. It changes no product code.

## Decision

The guarded method passed the frozen screen against stock auto on all
four new inputs. The extra lookup failed to establish a benefit over
a hard cap. Keep the default unchanged. A production implementation
would need to justify building two indexes and running synthetic
searches when a simpler rule may suffice.

The table reports ratios of mean first-page response body bytes to
stock, typing / lookup. Each mix has 300 draws. Loss counts are raw
candidate draws more than 10% above stock. Max is the largest raw
individual ratio across both mixes.

| Source | Rows | #138 | Raw candidate | Selected | Losses | Max |
| --- | ---: | --- | --- | --- | --- | ---: |
| Japan Post offices | 22,413 | .392 / .297 | .392 / .297 | candidate | 0 / 0 | 1.028 |
| Goodbooks | 10,000 | .751 / .753 | .781 / .783 | candidate | 75 / 55 | 1.578 |
| OpenFlights | 7,698 | .667 / .797 | .726 / .828 | candidate | 26 / 32 | 1.726 |
| Spanish Wikipedia | 40,000 | .749 / .773 | .816 / .867 | candidate | 12 / 9 | 2.023 |
| Spanish, 2k cap | 40,000 | .787 / .825 | .878 / .949 | stock | 0 / 2 | 1.806 |

Mean times below are measured milliseconds from stock to raw candidate.
The last two columns show the largest raw percentile ratio over both
mixes and protocols. For the 2k cap the selected policy reuses stock,
so selected ratios are 1 by construction. Its calibration lookup J
increased 0.69% on each protocol despite fewer bytes. The guard missed
a small gain in the evaluation sample.

| Source | H1 typing | H1 lookup | H2 typing | H2 lookup | Worst p50 | Worst p95 |
| --- | --- | --- | --- | --- | ---: | ---: |
| Offices | 267 → 255 | 262 → 243 | 269 → 257 | 259 → 240 | .964 | .932 |
| Books | 342 → 292 | 379 → 297 | 342 → 291 | 377 → 298 | .998 | .689 |
| Airports | 280 → 258 | 280 → 263 | 282 → 260 | 280 → 262 | .986 | .784 |
| Spanish | 340 → 310 | 362 → 318 | 340 → 310 | 362 → 319 | .986 | 1.036 |
| Spanish, 2k cap | 292 → 289 | 314 → 313 | 294 → 291 | 313 → 310 | .990 | 1.002 |

Build observations are one run per layout. The last column excludes
training and gate searches. Costs and timings vary with contention.

| Source | Dictionary buckets | Files | Index size ratio | Build seconds |
| --- | --- | --- | ---: | --- |
| Offices | 16 → 256 | 3090 → 3428 | 1.013 | 3.17 → 3.52 |
| Books | 1 → 8 | 4966 → 1388 | .633 | 6.75 → 2.06 |
| Airports | 1 → 4 | 685 → 519 | .895 | 1.04 → .88 |
| Spanish | 2 → 8 | 3746 → 2093 | .886 | 4.15 → 3.15 |
| Spanish, 2k cap | 2 → 8 | 998 → 1004 | 1.0004 | 1.82 → 1.79 |

## Did the second lookup help?

The conditional training estimates were negative in every observed
group. None of the 3,000 test draws reopened under the new rule.
The candidate and the fixed six-file cap read identical body lengths
on every draw. The 20-text criterion for showing a gain was unmet.

The previous wave rule reopened on 39 draws with 33 distinct texts.
All 39 were timed separately on the same bounded files with and
without completion. Summed over two passes, completing the dictionary
took 1.190 times as long on H1 and 1.193 on H2. The separate ratios
were 1.214 / 1.218 for books, 1.169 / 1.174 for Spanish and
1.184 / 1.181 for Spanish with 2k files. The latter repeats six
Spanish queries. These selected cases do not estimate population
latency. Avoiding their extra round is also possible with a hard cap.

Ordered IDs matched on 15,000 local evaluation searches, 2,000
primary HTTP searches and 312 targeted HTTP searches. Office
addresses include street and building information from a different
Japan Post file than the earlier town data. Geographic names can
overlap. The Spanish sample uses the same source family as other
Wikipedia languages. These four sources do not establish a guarantee
for arbitrary data or network conditions.

## Exploratory direct comparison with #138

After seeing the local byte totals, we ran an additional 2,000
HTTP first pages with the same sample and opposite passes. All IDs
and body lengths matched local observations. The comparator uses the
pinned #138 sizing and six-file cap with the same query-local reader
as the other variants. Rebuilt file counts, index sizes and bucket
counts were checked against the primary run. The direct reports
reuse the primary local evaluation arrays and fitted decisions.
Only the HTTP timings and build measurements are new.

The ratios below compare the raw candidate with #138 even for the
tight case where the guard chose stock. Columns show typing / lookup.

| Input | H1 mean | H2 mean | H1 p95 | H2 p95 |
| --- | --- | --- | --- | --- |
| Offices | .997 / 1.002 | .998 / 1.002 | .995 / 1.002 | 1.011 / 1.012 |
| Books | 1.002 / 1.003 | 1.008 / 1.007 | .974 / .982 | 1.020 / 1.008 |
| Airports | 1.002 / 1.001 | 1.001 / 1.001 | .998 / .999 | .999 / .996 |
| Spanish | .988 / .993 | .993 / .994 | .988 / 1.001 | 1.000 / .986 |
| Spanish, 2k cap | .980 / 1.014 | .989 / 1.017 | .834 / 1.030 | .807 / 1.050 |

Under the standard budget all mean differences were within 1.2%.
The #138 layout read fewer bytes in six of eight mixes and tied
in both office mixes. This sample gives little reason to pay for
conditional training. A simpler baseline for future evaluation is
#138 with a budget guard and a fixed six-file limit. That combination
still needs its own test, including the earlier tight-budget and rare
outlier cases.

## Method

The dictionary ceiling is the power of two nearest to the estimated
total dictionary row bytes divided by one file's fixed cost, rounded
on the log scale and clamped to at least one. The search minimizes
expected multi-key lookup cost over powers of two within that ceiling
and the host budget. It uses the same probes, small-table shortcut,
posting allocation, 100,000-byte round cost and [guard](../guard.mjs)
as the development run. See [the build hook](../prepare.mjs).

The reader first opens up to six dictionary files. When some files
remain and no key is known absent, [the estimator](benefit.mjs)
groups the request by two observable counts. These are the potential
extra posting waves for the smallest frequency seen and the H1 waves
needed to read the deferred files. For each training example in that
group, run both actions on the same index with fresh client caches.
For each protocol estimate

    E[savings | group] = mean(J(stop at six) - J(complete lookup))
    J = body bytes + 300 * GETs + 100000 * sum over groups of ceil(GETs / capacity)

Capacity is
6 for H1 and 32 for H2. A group in the cost trace begins when a read
starts with no outstanding reads. This estimates dependencies. The
HTTP measurements time actual requests independently of this score.

Choose completion only with two or more distinct training texts and
strictly positive savings on both links. This minimizes estimated
conditional cost for two actions when their rankings agree. The
tie and disagreement rule favors fewer requests. No confidence bound
or guarantee for an individual query follows. A rare valuable lookup
can be hidden by the group mean. New strings are sampled from the
index using [synthetic search mixes](../../partitioning/queries.mjs).
The approach still requires training reads and two candidate builds.

All data sets use the same rule. Each setting trains on 600 draws,
chooses one layout using 120 separate draws, then compares five
variants on 600 test draws. Texts never cross stages within a setting.
Draws can repeat within a stage. The Spanish budget repeat reuses the
same rows and draws. No real user logs were used.

## HTTP conditions and audit

The [transport](../../sizing-validation/transport.mjs) runs real
HTTP/1.1 on six keep-alive sockets and cleartext HTTP/2 on one
connection with 32 streams. Independent local servers serialize
response body delivery at a modeled 10 Mbps with 80 ms delay.
Five settings shared one machine. Timings include manifest, search
and decode with a warm connection and a fresh application cache.
They exclude TLS, public internet conditions, browsers and CDNs.
Each percentile uses 25 sampled draws twice in opposite order.
The p95 is the 48th sorted time among 50 observations. A few
draws can move it considerably.

[Results](results) store body lengths in draw order and HTTP times
in microseconds, ordered by pass, mix and sampled draw. The targeted
arrays pair hard cap and completion within a pass. Training pairs
contain estimated costs and local timings. Query hashes identify
repeated strings. Every measured search checks ordered first-page IDs
against a scan. Timed searches also check body lengths against local
reads. This follow-up measures the first 20 results only.

## Reproduction

Use Node 24 and Python 3, with a clean checkout including the pinned
#138 object. From the repository root run the following commands.
The four sources can change. Exact input hashes appear below.

```sh
npm ci
npm run build
git fetch origin pull/138/head
mkdir -p .sdb/hold
(
  cd .sdb/hold
  curl -fsSL https://www.post.japanpost.jp/service/search/zipcode/download/office/zip/jigyosyo.zip -o jp.zip
  curl -fsSL https://raw.githubusercontent.com/zygmuntz/goodbooks-10k/master/books.csv -o books.csv
  curl -fsSL https://raw.githubusercontent.com/jpatokal/openflights/master/data/airports.dat -o airports.csv
  curl -fsSL https://dumps.wikimedia.org/eswiki/latest/eswiki-latest-all-titles-in-ns0.gz -o es.gz
  gzip -dc es.gz > es.tsv
  shasum -a 256 jp.zip books.csv airports.csv es.gz
)
node benchmarks/sizing-validation/prepare138.mjs
node benchmarks/joint/prepare.mjs
cd benchmarks/joint/holdout
python3 inputs.py
node --test ../*.test.mjs *.test.mjs
mkdir run
for name in jp books es tight airports; do
  node --import ../reader.mjs run.mjs "$name" "run/$name.json" &
done
wait
node summary.mjs run
for name in jp books es tight airports; do
  node --import ../reader.mjs run.mjs "$name" "run/$name-direct.json" "run/$name.json" &
done
wait
node direct.mjs run
```

SHA-256 of downloaded files

```
2bd04ce81c31b1eef173821663695505f7e682387812a2071683969bdc06ca54  jp.zip
4d21d0e0433128657c752e3a3d0405ac0ec11675d6c70c64cb0abf4ab1acb76a  books.csv
9387cdb38df5bd664da823f8ccb69fdd9b33a1888f5b7cca09c34a3cd9ff59f9  airports.csv
a09aae0d035ad2f44bf28c45f17eafe7c635041f2f073d384dac427b422e80a5  es.gz
```
