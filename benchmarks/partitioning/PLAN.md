# Evaluation plan

This plan and the code were committed before the final data was downloaded. The rules were chosen on MoMA, Aozora and synthetic titles. Those numbers are exploratory.

## Data

| Group | Set | Rows | Order | Filter |
|---|---|---|---|---|
| development | synthetic, MoMA (40,000), MoMA with departments (10,000), Aozora (17,840) | as listed | id | department in one set |
| final | [Project Gutenberg catalog](https://www.gutenberg.org/ebooks/offline_catalogs.html), book titles | 40,000 | book number | language |
| final | [Japanese Wikipedia](https://dumps.wikimedia.org/jawiki/) article titles, dump of 2026-12-01 | 40,000 | title | none |
| final | [GeoNames](https://download.geonames.org/export/dump/) `cities500`, place names | 40,000 | population | none |

Rows are sampled by the MD5 of their id. Each report has the SHA-256 of the rows.

## Queries

No log of real searches is available. Queries are drawn from the titles, so frequent text is searched often. `typing` is mostly pairs and runs of 3 or 4 characters. `lookup` is mostly words, phrases of two words and word pairs from different titles. Rules that learn from queries see 300 `typing` queries (seed 11). They are judged on 300 new `typing` queries (seed 22) and on 300 `lookup` queries (seed 33), a mix they never saw. With a filter, every other query uses it.

## Workloads and costs

- Pages of 20. After each page the reader continues with probability 0, 0.25, 0.5 or 0.75, or always. 0.25 decides.
- Networks: 20 ms and 100 Mbps, 60 ms and 20 Mbps, 150 ms and 5 Mbps. Latency is one round trip for each round plus transfer time.
- Files: at most 10,000 posting files, half of a host limit of 20,000. A rule that needs more doubles its size until it fits. Fixed sizes that need more are infeasible.
- Bytes include the manifest, dictionary and filter directory of the real index. Posting files are real Parquet files with the library's options. Decoding time is not measured.

## Rules

Unbatched lists, `auto`, seven fixed sizes from 32 to 2048, and the rules in [rules.mjs](rules.mjs): `break-even`, `growing`, `auto growing`, `per token` and `variable`. `auto growing` is the candidate for a change. The others are there to explain it.

## Decisions

Ratios are to `auto`, for all queries of a set and mix.

1. Change to `auto growing` if all of these hold in all three final sets and both mixes. Otherwise keep `auto`.
   - bytes at 0.25 at most 1.02, and full bytes at most 1.00
   - full bytes at most 0.95 in at least two sets
   - p95 of the first page at most 1.05 on every network
   - no more files than `auto`
   - filtered queries: bytes at 0.25 at most 1.05
   - largest round at most 1.25, or below 1 MB
2. One fixed size per index is good enough if `auto` stays within 1.10 of the best feasible fixed size, in bytes at 0.25.
3. Ask for workload information only if `per token` or `variable` reads at most 0.95 of the bytes of `auto growing` on the unseen `lookup` mix, in at least two sets.

## Checks and stopping

- The real client reads every query from the index that `auto` builds, and every third query from the others. IDs and order must equal a scan.
- If the posting bytes predicted for the first pages with the fixed size nearest to `auto` differ from the client's by more than 3% in total, a set gives no conclusion.
- Each set runs once. A crash may be fixed and the run repeated, and the fix is recorded. Rules, seeds and thresholds do not change after the first final report. A failed threshold is a result.
- `http.mjs` repeats 60 first pages per set over a socket and compares the times with the latency formula.
