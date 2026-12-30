# Counting round trips when sizing files

Third study of `postingRows: "auto"`, after [cuts](DECISION.md) and [shared files](SIZING.md). The [plan](TRIPS-PLAN.md) was committed before the final data was downloaded. Nothing in the library changes here.

## Result

One cost explains why saving bytes can make a search slower, and the rule that follows from it made the first page faster on all five unseen sets, for HTTP/1.1 and HTTP/2. **It missed one condition of the plan:** on French streets the `typing` queries read 1.5% more bytes for the first page, and the plan allowed no increase. By the plan we do not recommend it as it stands.

| "Round trips" / `auto`, typing / lookup | First page bytes | All pages bytes | Mean ms, HTTP/1.1 | Mean ms, HTTP/2 | p95 ms, HTTP/1.1 | Files | Index bytes |
|---|---:|---:|---:|---:|---:|---:|---:|
| Korean Wikipedia | 0.23 / 0.19 | 0.23 / 0.19 | 0.92 / 0.86 | 0.93 / 0.90 | 0.68 / 0.65 | 709 → 5,692 | 1.76 |
| Russian Wikipedia | 0.64 / 0.57 | 0.71 / 0.62 | 0.94 / 0.92 | 0.94 / 0.92 | 0.79 / 0.79 | 4,527 → 2,508 | 0.87 |
| French streets, 4,430 rows | **1.015** / 0.91 | 0.73 / 0.76 | 0.97 / 0.97 | 0.97 / 0.97 | 0.77 / 0.76 | 500 → 352 | 0.89 |
| Met, 14 columns, filter | 0.70 / 0.65 | 0.52 / 0.54 | 0.70 / 0.68 | 0.76 / 0.73 | 0.44 / 0.51 | 17,651 → 2,520 | 0.45 |
| National Gallery of Art, 10 columns | 0.83 / 0.78 | 0.67 / 0.70 | 0.82 / 0.77 | 0.84 / 0.79 | 0.71 / 0.65 | 6,635 → 2,029 | 0.68 |

Bytes are real reads of the real client, 300 queries for each cell. Times are a formula at 80 ms and 10 Mbps. No mean or p95 rose on any of three networks. [All results](results/trips.md).

The miss is 0.2 KB for each query, on a set with 30% fewer files and a lower p95. Whether that is a fair trade is a decision for the change to the library, not something this study can settle after seeing the data.

## The cost

A page costs, in bytes, **J = Σ over rounds of (bytes of the round + D · ⌈files / C⌉)**. D is what a connection carries during one round trip, about 100 KB: 80 ms at 10 Mbps. C is the number of files read at once, six with HTTP/1.1. The bytes include the manifest, the dictionary and the filters.

Three results that pointed in different directions are the same sum:

| For each query | Bytes | Turns of D | J, in KB |
|---|---:|---:|---:|
| **Fewer bytes, slower.** Russian Wikipedia, `lookup`, HTTP/1.1, shared files by [SIZING.md](SIZING.md) | 32.9 → 20.7 KB | 3.42 → 4.05 | 377 → 429 |
| The same with at most six dictionary files and longer blocks | 32.9 → 18.8 KB | 3.42 → 3.28 | 377 → 349 |
| **Larger blocks, fewer bytes and faster.** Met, `typing`, HTTP/1.1 | 84.6 → 58.9 KB | 5.42 → 3.82 | 630 → 443 |

The third is a dictionary that outgrows what shorter lists save. [#136](https://github.com/udus122/static-db-builder/pull/136) moved GeoNames lists of over 82 rows out of shared files: postings shrank by 243 KB over 300 queries and the dictionary grew by 426 KB. Rounds stay the same, so J rises by the difference. With the rule the number of dictionary files follows its encoded size, new columns included, so the growth makes more files and not larger ones.

One thing follows at once. The mean search in this table reads 19 to 85 KB, less than one D. **A change that saves bytes and adds a turn loses on time**, however good the ratio of bytes looks.

## The rule

H is the fixed part of a file and r the bytes of a row, both from two samples of the table.

| Step | Why | What it adds |
|---|---|---|
| Shared files and dictionary hold H bytes of rows each | They are read together, so splitting them costs no turn. See [SIZING.md](SIZING.md) | Most of the bytes |
| A search reads at most six dictionary files, those with most of its pairs | A seventh file costs D with HTTP/1.1. Rows are checked against the text, so any subset of the pairs gives the right result | Removes most of the loss on HTTP/1.1 |
| Blocks of long lists hold √(H·D) bytes of rows | Blocks of H are best for bytes and blocks of about D for time. The middle has the smallest worst factor from both | Most of the time, and most of the files |

The last step has the clearest effect. `auto` aims at a fixed number of bytes for a block, 3 to 7 KB. A table with ten columns has H of about 4 KB, so its blocks are as good as they can be for bytes and far from it for time.

## How sensitive it is

On four development sets we moved one part at a time:

| Change | First page bytes | Mean time |
|---|---:|---:|
| Half or twice H in each dictionary file | 0.87 to 1.25 | 0.99 to 1.01 |
| 0.5, 2 or 4 times H/r as the length above which a list gets files of its own | 0.91 to 1.17 | 1.00 to 1.01 |
| No limit on dictionary files, HTTP/1.1 | 1.00 to 1.13 | 1.00 to 1.15 |
| D of 250 instead of 100 KB | Same blocks on three of four other sets | |

So how many files the dictionary and the shared lists get, and which lists leave, matters for bytes and hardly for time. A better choice of the lists that leave, the question of [#134](https://github.com/udus122/static-db-builder/issues/134), has little left to win once the files have the right size. Dictionary files of half the size read up to 13% fewer bytes. We did not adopt that, because it came from these sets.

## Where it loses

- **Dense lists.** If the first rows of a list match, a longer block reads rows for nothing. Up to 43% of the queries on an unseen set read over 10% more bytes. Up to 5% took over 10% longer with HTTP/1.1.
- **Many distinct characters.** Files grow from 709 to 5,692 on Korean, because `auto` has too few shared files there. In the four other sets files fell by 30 to 86%.
- **The limit of six files without longer blocks** is not safe. On the Met it raised the mean of `lookup` by 6% with HTTP/1.1, because the rarest pair can be in a file that was not read.

## How far to trust this

- The formula was checked on Russian Wikipedia with [trips-http.mjs](trips-http.mjs), a local server with 80 ms and a shared 10 Mbps, 100 `lookup` queries. Measured means were 2 to 3% above it for each of three layouts and both protocols: 311 ms for `auto`, 361 for shared files alone and 293 for the rule with HTTP/1.1. The measured times include decoding. No real network was used.
- D is one number for all networks. The time was also computed for 20 ms at 100 Mbps and 200 ms at 2 Mbps, where D is 250 and 50 KB.
- New connections, which start slowly, are not in this formula. The formula of SIZING.md has them and was not applied here.
- Queries come from titles, not from users. Sets have at most 40,000 rows, those with many columns 15,000.
- [sizing.mjs](sizing.mjs) and [capped.mjs](capped.mjs) change the compiled writer and client in memory. The files are real. A change to the library needs its own tests, above all for file limits: the search for a size in `sizing.mjs` ends at one shared file even if the lists with files of their own still exceed the budget.

## After the study: a second read of the dictionary

The rule was checked again before it went into the library, and the limit of six files alone did not hold up. For "comtesse the" on the National Gallery of Art, the only pair with a short list (14 rows) was in a file that was left out. The search read 99 instead of 15 KB. On a million titles of the German Wikipedia with a budget of 2,000 files, the limit made `lookup` 19% slower than `auto` with HTTP/1.1.

The library therefore reads the other dictionary files when every pair in the first six has more rows than a block. A list within one block is a single file, so no other pair could save a round trip. A longer one can cost several.

The conditions were fixed before the builds were read: no more bytes or mean time than `auto`, p95 at most 5% higher, and no search over 1.5 times slower by the formula. All four sets of the [allocation study](../../research/shared-file-allocation/README.md) met them. Korean dictionary and English words had not been used for this rule before. Times are measured with a local server at 80 ms and 10 Mbps. Ratios to the earlier `auto` are for `typing` / `lookup`:

| Set, 20,000 rows | First page bytes | Mean, HTTP/1.1 | p95, HTTP/1.1 | Mean, HTTP/2 | Slowest search, formula | Files |
|---|---:|---:|---:|---:|---:|---:|
| Japanese addresses | 0.33 / 0.21 | 0.95 / 0.85 | 0.95 / 0.75 | 0.95 / 0.88 | 1.00 / 0.95 | 1,169 → 3,473 |
| Korean dictionary | 0.66 / 0.30 | 0.93 / 0.80 | 0.78 / 0.78 | 0.92 / 0.82 | 1.03 / 0.94 | 2,922 → 3,182 |
| English words | 0.91 / 0.89 | 0.98 / 0.96 | 0.79 / 0.77 | 0.98 / 0.96 | 1.01 / 1.01 | 409 → 365 |
| National Gallery of Art | 0.75 / 0.68 | 0.79 / 0.75 | 0.76 / 0.68 | 0.81 / 0.78 | 1.03 / 1.35 | 8,477 → 2,351 |

With a budget of 2,000 files, bytes were 0.28 to 0.91 times and the mean time by the formula 0.82 to 0.99 times those of `auto`.

On the million German titles the mean time by the formula was 0.90 / 0.94 times that of `auto` with 20,000 files and 0.99 / 0.97 times with 2,000, from 25 queries of each kind. The second read has a price: on sets of up to 40,000 rows the mean time rose by up to 5% against the limit alone, and stayed below that of `auto`.
