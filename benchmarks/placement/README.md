# When does a short list need its own file?

The [partitioning decision](../partitioning/DECISION.md) keeps auto.
Here we hold its cuts fixed and vary only which lists qualify for a
dedicated file. Compare the normal threshold B (the auto chunk size)
with 32, the threshold implicit in an earlier variable-cut experiment.
Both respect the writer's available slots. The reader is unchanged.
The number 32 is an experimental control, not a recommended boundary.

## Why separate these decisions?

In 10,000 Japanese addresses, four of twelve queries routed to lists
of 33 through 256 rows. They accounted for 47,836 of 66,966 body bytes
saved by the earlier variable rule at limit 20. Making more lists
eligible for their own files with *unchanged* cuts saved 41,404 bytes
across the twelve queries. The four contributed 44,130 bytes, seven
longer queries paid 3,459 extra bytes outside postings and the last
short query saved 733 bytes. Even an untouched key can pay for a
larger dictionary or benefit from a smaller shared file.

| Input | Mean first bytes, auto → placement only | Files | Worst cumulative byte increase |
| --- | ---: | ---: | ---: |
| Postal | 25,305 → 21,854 | 213 → 630 | 2.86% |
| Airports | 13,564 → 13,252 | 1,026 → 1,248 | 0.49% |
| TypeScript | 12,162 → 11,535 | 697 → 959 | 2.11% |
| Prose | 12,786 → 13,204 | 1,713 → 1,844 | 5.51% |

Means pool first pages of 20 and 50. A fresh client followed all
pages in ID order. Loopback HTTP response bytes and read counts matched
local reads per page. The prose sample had no query in the middle group.
Its planned rank 450 did not exist for bigrams. The exploratory run used
430. This was not a successful independent corpus holdout.

[The selector](compare.mjs) screens layouts at 5,000 files and 64 MiB,
then limits cumulative bytes, reads and local read rounds at each observed
query, limit and page to 1.10 times auto. This preserves that limit for
any common nonnegative mixture of those observations. It says nothing
about new queries or wall time. Minimize pooled first-page bytes among
survivors, keeping auto on ties. [The full comparison](risk.csv) includes
fixed 64, first 32 then 256 (variable), sequential and [window](windows.md)
minimax cuts, and window cuts with the placement change (combined).
Window cuts improved the mean for each input but cost up to 69.4% more
on a TypeScript page. At a strict factor of 1 all four kept auto.

At 1.10 the selector chose placement alone for the first three datasets
and auto for prose. We froze these choices and tested twelve disjoint
strings per corpus. [Validation](validation.csv) found mean first-page
savings of 22.5%, 3.1% and 20.8% respectively. No tested page increased
reads or rounds. The largest observed byte regression was 2.7%. Different
strings can reach the same bucket. Prose reused auto and provides no
evidence for changing it.

## Evidence and reproduction

The [archived experiment](https://github.com/udus122/static-db-builder/tree/9246c3741eb3689ff46c6732949d0dd7214fc88f/benchmarks/partitioning/research)
contains the original protocols, input digests, scripts, tables and
literature notes. Use that exact revision in a separate checkout for
replay. Its historical harness and the current study have different
files with the same names. The archived ranking script prints risk.csv.
The separate [HTTPS check](wan.md) uses the deployed demo only.

Run the focused tests from the root with Node 24.

```sh
node --test benchmarks/placement/*.test.mjs
```
