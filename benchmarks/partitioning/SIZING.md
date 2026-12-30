# Sizing the files that terms share

Date: 2026-12-30. Follows [DECISION.md](DECISION.md), which found that cuts matter little where lists are short. Plan, committed before the holdout data was downloaded: [SIZING-PLAN.md](SIZING-PLAN.md). All numbers: [results/sizing.md](results/sizing.md).

## Decision

**Propose a separate change to `postingRows: "auto"`: let every file that terms share hold about as many bytes of rows as its fixed part.** It met every threshold of the plan on five unseen sets. Nothing in the library changes here.

| "Excess 1" / `auto`, typing / lookup | First page bytes | All pages bytes | p95 | Files | Index bytes |
|---|---:|---:|---:|---:|---:|
| Japanese addresses | 0.38 / 0.35 | 0.58 / 0.53 | 0.76 / 0.76 | 1,441 → 6,592 | 1.68 |
| Chinese Wikipedia | 0.27 / 0.26 | 0.27 / 0.26 | 0.75 / 0.79 | 716 → 5,325 | 1.70 |
| German Wikipedia | 0.59 / 0.70 | 0.81 / 0.77 | 0.86 / 0.99 | 3,440 → 3,504 | 1.00 |
| Tate, with a filter | 0.78 / 0.84 | 0.92 / 0.93 | 1.00 / 1.00 | 9,441 → 9,869 | 1.01 |
| PyPI names | 0.80 / 0.92 | 0.83 / 0.92 | 1.00 / 1.00 | 545 → 658 | 1.03 |

Bytes are real reads of the real client, 300 queries for each cell. p95 is a formula for a new connection, on the network where the rule does worst.

It is **not safe for each single query.** On PyPI names, 32% of the `lookup` queries read over 10% more on the first page, at worst 1.45 times. The worst query of all sets read 1.65 times. See [Where it loses](#where-it-loses).

## The rule

A file has a fixed part of H bytes and r bytes for each row. Measure both with the real writer, on rows of the table itself.

1. **Shared files:** use as many as it takes for each to hold H bytes of rows, for the lists, the dictionary and the filter directory.
2. **Files of its own:** a list longer than H/r rows would fill a shared file alone, so it leaves.
3. **Cuts of long lists:** stay as they are. Here the next file waits for the one before, so its fixed part is H plus a round trip, and the blocks have to be larger. [MODEL.md](MODEL.md) has that case.
4. **Too many files:** double the bytes of rows for each file until they fit.

One question decides all four: does the file save more than its own fixed part costs?

The writer now sizes shared files for 8 KB. It also counts the rows of lists that have files of their own, so shared files are too few where most rows are in short lists and too many where few are. A threshold of its own for each data set would hide that. In Aozora Bunko 128 files became 2,048, in MoMA 2,048 became 256.

## Why it is right without knowing the queries

Take a table of V bytes of rows that is hashed into B files, and one list of n rows in it.

**Bound.** With B = V/H, the mean over the hash of the bytes read is at most H + rn + V/B = 2H + rn, less than twice the H + rn of a file with that list alone. It holds for each list, so it holds for every mix of queries.

**Price.** The files take B·H + V = 2V, twice the bytes of the rows.

**Why one H and not two.** With e·H bytes of rows in each file, a read is within 1 + e of the ideal and storage within 1 + 1/e. The larger of the two is smallest at e = 1. No other value has a reason of its own, only a preference for fewer files or fewer bytes.

**No scheme of whole files does better for tiny lists.** For a list that is tiny next to H, a read within 1 + e needs a file with at most about e·H bytes of rows, so at least V/(e·H) files.

**Why long lists leave.** A list of n > H/r rows costs every neighbour in its file more than H, which breaks their bound. In a file of its own it reads the ideal, and the file has more rows than fixed part, so the price holds as well. Without these lists the variance of what a read gets for nothing is at most Σ(rnᵢ)²/B ≤ H·V/B = H². A bad hash is rare too.

`test/sizing.test.mjs` checks the bounds. Rounding B to a power of two puts √2 in place of 1 for the rows in a file.

## Earlier work

The [first study](MODEL.md) and [#132](https://github.com/udus122/static-db-builder/pull/132) cover compression of posting lists, variable blocks, robust design and object storage. For shared files these are closer:

| Work | What it says | What carries over |
|---|---|---|
| [Faloutsos and Jagadish, 1992](https://www.vldb.org/conf/1992/P363.PDF) | Skewed lists need larger records for frequent values and small ones for the rest | One size for all lists is wrong. Their records grow with inserts, ours never change |
| [Tomasic, Garcia-Molina and Shoens, 1994](https://vldb.org/dblp/db/conf/sigmod/TomasicGS94.html) | An index that separates short lists from long ones | The same split. Its purpose is updates |
| [Moffat and Mackenzie, 2022](https://arxiv.org/abs/2211.06030) | With headers of h bytes and n bytes of payload, the block of √(2hn) bytes minimizes headers plus waste | The same balance between fixed part and waste. They count space once, we count each read |
| Searchable encryption: [Cash and Tessaro, 2014](https://eprint.iacr.org/2014/308), [Asharov and others, 2016](https://u.cs.biu.ac.il/~asharog/slides/ANSS16.pdf) | Trade-offs between space, regions read and "read efficiency", the bytes read over the bytes of the answer, for lists packed into bins | Our bound is on read efficiency, with the fixed part in the ideal. Their lower bounds come from hiding which lists exist, so they do not apply |
| [Aamand, Indyk and Vakilian, 2019](https://arxiv.org/abs/1908.05198) | Frequent items get buckets of their own and the rest are hashed. A constant share of the buckets for each is enough under Zipf | Isolating the frequent helps the rest. We get the threshold from H/r, without assuming Zipf |
| [Airphant, 2021](https://arxiv.org/abs/2112.13323) | An index on object storage that sets aside 1% of its bins for the most common words | The same idea with a fixed share. Queries are uniform over words there by default |
| [Federgruen and Groenevelt, 1986](https://pubsonline.informs.org/doi/fpi/10.1287/opre.34.6.909) | When taking the best next step is optimal for sharing out a budget | With known query weights, files could go where they save most. We tested no such rule |

None of them has whole immutable files, a fixed part for each and unknown queries together. We did not search exhaustively and do not claim that the rule is new.

## What moved the numbers

On the development sets we changed one thing at a time. Except in the first column, lists of up to `auto` rows stay in shared files.

| Bytes of the first page / `auto`, typing | More rows in files of their own (over 32) | Shared files by the rule | Dictionary by the rule | Shared files and dictionary by the rule |
|---|---:|---:|---:|---:|
| Japan Post addresses | 0.86 | 0.84 | 0.54 | 0.38 |
| Japanese Wikipedia | 0.85 | 0.77 | 0.45 | 0.22 |
| Aozora Bunko | 0.93 | 0.69 | 0.50 | 0.19 |
| GeoNames | 0.96 | 0.97 | 0.69 | 0.65 |

- The dictionary saves the most. It was not part of either study's candidates.
- Moving lists of 33 to 256 rows out, the change that #132 suggests, helps on these sets as well. Most of that comes from smaller shared files. With four times the shared files and no list moved, Japanese Wikipedia read 0.80 with 2,327 files, against 0.85 with 2,110. The first page of no query got larger, against 2.5% at worst.
- A threshold of its own is fragile. Between 32 and 82 rows GeoNames went from 0.96 to 1.01, because the numbers of the files make the dictionary larger.

## Where it loses

A search reads the dictionary entries of all its pairs of characters. With a small alphabet the whole dictionary is 4 to 13 KB, and a long search now reads most of its files, each with a fixed part. PyPI names are the worst case: 1.67 times the requests on `lookup`, and 4.2 instead of 3.6 KB of dictionary. The loss is limited, because all files together have at most twice the bytes of the rows.

On a new connection this can cross the limit of the first round trip. On the development sets the p50 of `lookup` rose by 1.29 on OurAirports and 1.21 on MoMA for the mobile network. On the holdout sets it did not rise.

**HTTP/1.1 is worse.** Browsers open about six connections to a host, so more files wait for a second turn. [connections.mjs](connections.mjs) puts the reads in a formula with 80 ms and 10 Mbps, added after the evaluation. For `lookup` on German Wikipedia the mean first page rises from 308 to 354 ms with six files at once, and falls from 308 to 303 ms without that limit. On OurAirports it rises from 310 to 346 ms. On the addresses and Chinese Wikipedia it falls in both cases. An implementation should be judged on both protocols. [TRIPS.md](TRIPS.md) follows this up.

Two repairs in the writer failed. Taking the smallest worst ratio over 1 to 16 keys chose the same files. Counting everything below 14.6 KB as equal kept the dictionary in one file, and the first page of GeoNames grew by 20%. The better place is the reader: it does not need every pair to find a rare one. That is untested.

## What two parallel studies add

[#132](https://github.com/udus122/static-db-builder/pull/132) and [#135](https://github.com/udus122/static-db-builder/pull/135) asked the same question with their own code and also keep the cuts of `auto`. They stay unmerged. These results are not in the sections above. We read their reports and did not run them again.

- **Fewer bytes can be slower.** In [#135](https://github.com/udus122/static-db-builder/blob/c8389906e57c87c4d198564d717e378c39a98168/research/posting-partitioning/decision-record.md) blocks of 64 instead of 256 rows on Japanese addresses saved 4.5% of the bytes and raised p95 by 21% at 40 ms and 20 Mbps, because rare matches needed one more round trip.
- **Wide rows need larger blocks.** On Tate with ten columns `auto` chose 64 rows. Blocks of 512 rows read 23% less for the first page with a quarter of the files. At 80 ms and 10 Mbps p95 fell from 936 to 427 ms with HTTP/1.1 and from 802 to 426 ms with HTTP/2. Our sets have narrow rows, so an implementation should also be judged on a wide table.
- **How to read its network tables.** Two profiles are labelled 20 ms / 50 Mbps and 50 ms / 25 Mbps, but the [code](https://github.com/udus122/static-db-builder/blob/c8389906e57c87c4d198564d717e378c39a98168/research/posting-partitioning/experiments/http-bench.mjs) ran 15 ms / 50 Mbps and 40 ms / 20 Mbps. HTTP/2 header bytes are estimates, not the compressed bytes on the wire. The network was simulated on one machine.
- **Cuts for the first page have an exact solution.** For a fixed number of files [#132](https://github.com/udus122/static-db-builder/blob/3798f8d3a412aa17e8e4c21202ea3ce6af2ed5ea/benchmarks/placement/windows.md) finds the cuts with the smallest worst ratio, counting the windows of 1, 2, 4 and more files that the client requests together. They improved the mean on its four sets but cost up to 69% more on one page, so it is no default.

## If you choose otherwise

| Situation | Choice |
|---|---|
| Files are scarce or slow to deploy | "Excess 2", twice the rows in each file. About half the added files, and 0.44 / 0.42 instead of 0.38 / 0.35 on the addresses |
| Long searches in a small alphabet matter most | Keep the dictionary as it is and size only the shared lists |

## How far to trust this

- One deviation from the plan. The first run of `tate` stopped before any index was built, because some artworks have no medium and the harness cannot write an empty one. We left those rows out.
- [sizing.mjs](sizing.mjs) changes the compiled writer in memory. The files are real and the client is unchanged. A change to the library needs its own tests, above all for file limits and very large tables.
- Latency was not measured. Nor was decoding time. Queries come from titles, not from users.
- Two of the sets are Japanese addresses from different publishers. They describe the same country, so the second is a weaker test than a new subject.
- Sets have at most 40,000 rows, and PyPI has 15,000. With more rows the file limit decides sooner and the gain shrinks.
- Only `contains()` with `postingRows: "auto"` was tested. Other lookups use the same target sizes and may gain as well.
