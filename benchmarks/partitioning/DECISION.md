# Decision: keep one batch size per index

Date: 2026-12-30. Question: [issue 131](https://github.com/udus122/static-db-builder/issues/131). Theory: [MODEL.md](MODEL.md). Rules and thresholds, committed before the data was downloaded: [PLAN.md](PLAN.md), [commit d3c43bd](https://github.com/udus122/static-db-builder/commit/d3c43bd). All numbers: [results/summary.md](results/summary.md).

## Decision

- **Keep `postingRows: "auto"` as it is.** The candidate for a change, blocks that double in length, met every limit on regressions but saved 5% of full reads in one of three sets. The plan asked for two.
- **Do not ask for workload information.** Rules that learned from 300 queries did not beat the simple ones on queries of another kind.
- **Do not search for a better single size.** The largest gap to the best fixed size was 21% on Japanese Wikipedia, where short lists frequently share files.

## Results

These are simulated ratios to a budget-adjusted model of `auto`, over 300 queries each.
On Gutenberg the client chose 128 rows. The study doubled that to 256 to
fit 10,000 posting files. Both the baseline and the growing rule start
at 256. The 36% file saving compares 6,119 with 9,600 modeled posting
files. The other two sets needed no adjustment. The real client runs
are separate checks. Metadata bytes from the original client auto build
are reused for every layout, including its filter directory even when
cuts change. The simulator changes the prefetch policy with variable
block sizes as described in [MODEL.md](MODEL.md).

Full means all pages. Bytes include the manifest, dictionary and filter directory. p95 is the first page on the network where the candidate does worst.

| Doubling blocks / `auto` | Bytes, 25% continue | Full bytes | p95 | Posting files | Filtered bytes |
|---|---:|---:|---:|---:|---:|
| Gutenberg, typing | 0.96 | 0.83 | 0.94 | 0.64 | 0.96 |
| Gutenberg, lookup | 0.93 | 0.85 | 0.99 | 0.64 | 0.95 |
| Japanese Wikipedia, typing | 1.00 | 1.00 | 1.00 | 0.96 | |
| Japanese Wikipedia, lookup | 1.00 | 1.00 | 1.00 | 0.96 | |
| GeoNames, typing | 1.00 | 0.97 | 1.00 | 0.84 | |
| GeoNames, lookup | 1.00 | 0.98 | 1.00 | 0.84 | |

| Plan threshold | Outcome |
|---|---|
| Within the allowed regressions in bytes, p95, files, filtered reads and largest round | Met. The largest round of GeoNames grew 2.6 times to 28 KB, below the 1 MB allowance |
| Full bytes at most 0.95 in two sets | **Not met.** Gutenberg only |
| `auto` within 1.10 of the best feasible fixed size | **Not met.** 1.00 to 1.07 on Gutenberg and GeoNames, 1.21 (typing) and 1.10 (lookup) on Japanese Wikipedia |
| Learned rules at most 0.95 of doubling blocks on `lookup` in two sets | **Not met.** Japanese Wikipedia only, where `break-even`, which learns nothing, saves the same |

## Why

**Long lists.** Gutenberg titles use few distinct pairs of characters, 3,834 in all, so 209 of 300 `lookup` queries read a list of more than 585 rows. On those lists `auto` reads 1.21 times the bytes of a clairvoyant reader, doubling blocks 1.17 and the best cuts on the tested grid for the evaluated queries 1.02 (under the linear size, one block at a time). Doubling saves files more than bytes: 6,119 instead of 9,600.

**Where lists are short, cuts hardly matter.** In Japanese Wikipedia the median list of a query has 23 rows. The manifest and dictionary are 68% of the first `typing` page, and the rest is mostly shared files. 271 of 293 queries that read postings read a shared file. Those files have 3.24 MB, and the wanted lists alone would take 0.44 MB as files of their own. Size 32 wins there because it moves lists of 33 to 256 rows out of the shared files, which makes these smaller. Its first pages need more rounds, with a p95 of 198 instead of 145 ms. This analysis was added after the evaluation, with [shared.mjs](shared.mjs).

**Bytes and latency disagree.** Starting at break-even (`growing`) saves up to 12% of first-page bytes in Japanese Wikipedia and 9% in Gutenberg, but adds rounds: its first-page p95 is up to 1.65 times that of `auto`. The largest fixed sizes have the best p95 on Gutenberg and read up to 64% more on first pages. `auto` aims at a tenth of the read target, which is several times break-even and between the two.

**Learned rules overfit.** On Gutenberg `lookup`, `per token` read 1.08 and `variable` 1.08 times the bytes of doubling blocks. Fewer than half of the queries met a list seen in training. Cuts that suit one stopping point cost extra at another.

## When to change this

| Situation | What to do |
|---|---|
| Short lists, many distinct pairs, such as Japanese titles | Look at the size of shared files and of the dictionary first. Cuts come last. [SIZING.md](SIZING.md) has a rule for them |
| Frequent terms and a tight file limit | Doubling blocks deserve a proposal of their own. They used 36% fewer posting files on Gutenberg without a regression |
| Bytes matter more than round trips | Set `postingRows` near H/r + 1, about 40 to 85 rows here |
| Queries are known and stable | `sdb optimize` already measures them. Built-in learning is not worth it |

A proposal for doubling blocks needs an implementation in the writer and reader, and new data to judge it. The three sets here are no longer unseen.

## How far to trust this

- The client measured `auto`, unbatched lists and fixed sizes. The comparison tables simulate every rule using Parquet payloads. Against client runs at the matching fixed size (256 on Gutenberg, 256 on Wikipedia and 512 on GeoNames), the simulation differs from the real client by up to 2.9%, 0.1% and 0.1% respectively in aggregate first-page posting bytes, with the same full-traversal posting request counts on the checked queries. For the size 2,048 it is up to 8% off, because the library rewrites shared files that get too large.
- The client returned every ID in the order of a scan in all 600 queries per set with `auto`, and in a third of them with the other settings. As an exception to the planned order check, unbatched Gutenberg was compared without order, because lists split by a filter do not keep it.
- Request counts, rounds and peak round bytes cover postings only. The latency model excludes manifest retrieval and groups dictionary bytes into one response. The localhost HTTP server replayed response sizes with synthetic bodies, delay and bandwidth limits. In this replay, the median error of the latency formula was at most 3.5% for 60 first pages per set. p50 and p95 agreed within 5 ms. This confirms the arithmetic, not behavior on real networks. Slow start and connection limits are not in it.
- The queries are drawn from titles, not from users. That favors frequent text.
- Decoding time was not measured. Build time and memory were measured for library settings only, once each, with three builds running side by side. Smaller sizes cost more: Gutenberg took 82 s at 32 rows, 10 s at 256 and 7 s at 2,048, with a peak of about 1 GB for each.
- 40,000 rows per set. Longer lists make cuts matter more.
