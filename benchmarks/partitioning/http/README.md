# HTTP replication on addresses, airports and TypeScript

Keep auto for unknown workloads. It selected 256 on all three inputs.
On both new datasets the best feasible first-page byte saving at 50
results fell below the required 20%. No candidate could therefore pass
the [predeclared gates](../http-protocol.md). No holdout retries were
needed. The TypeScript sample is a repeat control.

## Measurements

The comparison used real HTTP/1.1 GETs on loopback. The separate
[public HTTPS check](../wan.md) used the existing demo over the Internet
and tested only its deployed layout. No experimental files were uploaded.

Means per query for the first 20 results and traversal in pages of 20.
Bytes count response bodies. Times include client work. Variable means
32 candidates first and then 256 at a time.

| Data | Layout | First bytes | First GETs | First ms | Full bytes | Full GETs | Full ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Addresses | auto | 25,305 | 3.50 | 2.153 | 28,906 | 4.50 | 2.690 |
| Addresses | variable | 19,724 | 3.50 | 1.915 | 26,177 | 5.25 | 2.788 |
| Airports | auto | 13,564 | 3.00 | 1.399 | 53,921 | 13.92 | 5.901 |
| Airports | 64 | 10,014 | 3.75 | 1.085 | 84,069 | 48.58 | 11.386 |
| Airports | 1024 | 20,821 | 3.00 | 1.764 | 45,700 | 5.33 | 4.014 |
| TypeScript | auto | 11,657 | 3.00 | 1.300 | 29,232 | 6.92 | 3.240 |
| TypeScript | 64 | 9,062 | 3.50 | 1.241 | 44,766 | 20.00 | 5.881 |

- For addresses, variable saved 22.1% on the first 20 and 9.4% over a
  full traversal. It needed 1,070 files versus 213 for auto. For the
  first 50, fixed 64 led on bytes with a 15.8% saving.
- For airports, fixed 64 saved 26.2% on the first 20 and 19.3% on the
  first 50. For traversal, 1024 minimized bytes and 2048 had the lowest
  observed mean loopback time. For fixed 64 the extra requests reversed
  the first-page timing advantage during traversal. Even on page one
  the 80 ms model favors auto over 64 (251 versus 261 ms), unlike the
  loopback measurement. These are different network conditions.
- For the control, first-page byte savings at 64 were again 22.3% and
  6.3%. Fixed 32 exceeded the 5,000-file cap for airports and the control.
  Mapping the fastest loopback result to a CDN would require measuring
  the competing layouts there. Small timing differences can reflect noise.

Across 33 builds, 792 local traversals and 2,376 HTTP traversals matched
the scan in order. Every page matched the local cumulative byte and
read counts. The server counted 31,830 GETs, 108,488,916 response body
bytes and 116 TCP connections across the three HTTP passes. Requests
include manifests and dictionaries. No response cache was used. The
server and client ran in the same process. Warm OS caches, connection
reuse and JIT warmup can affect timings. No TLS or HTTP headers are
included in the byte counts.

## Tables and reproduction

| Input | Workloads | Build and server totals |
| --- | --- | --- |
| [Japan Post](https://www.post.japanpost.jp/service/search/zipcode/download/utf-zip.html) | [postal](postal.csv) | [build](postal-build.csv) |
| [OurAirports](https://ourairports.com/data/) | [airports](airports.csv) | [build](airports-build.csv) |
| TypeScript 5.9.3 | [control](control.csv) | [build](control-build.csv) |

Use the [original column definitions](../README.md). HTTP times in ms
use the median of three weighted traversal times per query, then the
mean, median and nearest-rank p95 across 12 queries. The p95 is their
maximum. Local times have only one pass and run before HTTP. Rounds
and modeled links use local read overlap. Build CSV requests, bytes and
connections are server totals. RSS includes both client and server.

Run from the root with Node 24 after installing and building as in the
original study. The recorded run used Node 24.8.0 on Darwin arm64.
Use a new directory each time. The downloads change over time. Save
the inputs and compare digests before comparing measurements.

```sh
d=benchmarks/partitioning
r=.sdb/replication
mkdir -p "$r"
curl -fsSL https://www.post.japanpost.jp/service/search/zipcode/download/utf/zip/utf_ken_all.zip -o "$r/postal.zip"
unzip -p "$r/postal.zip" '*.csv' > "$r/postal.csv"
curl -fsSL https://davidmegginson.github.io/ourairports-data/airports.csv -o "$r/airports.csv"
shasum -a 256 "$r/"*.csv
node --test "$d/"*.test.mjs
node "$d/run.mjs" "$r/postal" postal "$r/postal.csv"
node "$d/run.mjs" "$r/airports" airports "$r/airports.csv"
node "$d/run.mjs" "$r/control" control
for name in postal airports control; do
  node "$d/report.mjs" "$r/$name"
  node "$d/report.mjs" "$r/$name" build
done
```

CSV SHA-256 and sampled search terms on 2026-12-30

- Postal source `360ed83b5599f215edfd79195d9a1f801334a84f0bbef5ff1aa115f419751c92`.
  Sample `5a10c34512a4b2ff90e71ec90f2b2f929a0efc23c20e0274ca1d0eda78182808`.
  京都, 島県, 岡県, 川市, 栃木, 上市, 北海道, 京都府, 福島県, 奈良県, 阜県岐, 津軽郡.
- Airports source `23576b3d9fd9b5de36615d2e9f59ffeeeadf98846a4f3a6327134a654c9c391f`.
  Sample `0bd4b4d147fef98b85e6302ef8b560ca784785b2fe20dd297cdb08dc967862c8`.
  or, po, he, tr, va, tz, ort, air, eld, hos, cou, oss.
- Control matched the original sample digest and queries. Frequency ranks
  include fragments crossing word or administrative boundaries. They
  measure literal substring search and do not model user intent.
