# Plan for the second study: how large is a file that several terms share?

Committed before any data set of the group `holdout` in [datasets.mjs](datasets.mjs) was downloaded. Only their HTTP headers were read, to see that they exist.

## Question

The [first study](DECISION.md) found that cuts in long lists hardly matter where lists are short, and that shared files and the dictionary do. An independent study, #132, found that moving lists of 33 to 256 rows out of shared files saves bytes. Can one rule, with a reason that holds for any data, size every file that several terms share?

## Development

Seen before this plan: MoMA, its departments, Aozora Bunko, Gutenberg, Japanese Wikipedia, GeoNames, Japan Post addresses and OurAirports. On these sets we tried thresholds of 8 to 128 rows for files of their own, 0.5 to 4 times the shared files, an excess of 1, 2 and 4 headers, and two variants of the dictionary rule that take the worst case over 1 to 16 keys for each search. Neither variant was better. One made the first page of GeoNames 20% larger.

## Rule under test: "excess 1"

A file has a fixed part of H bytes and r bytes for each row. H and r come from two files of 64 and 256 rows, written by the real writer from the rows of the table itself.

1. Every shared file holds H bytes of rows on average. This gives the number of files for the shared lists, the dictionary and the filter directory, rounded to a power of two.
2. A list that is longer than H/r rows would fill a shared file alone, so it gets files of its own. Its cuts stay as `auto` makes them.
3. If the files of the postings do not fit, the excess of H bytes doubles until they do.

No constant was fitted. "Excess 2" doubles H in steps 1 and 2 from the start. It is a second candidate for hosts where files are scarce and decides nothing.

## Data, queries and measures

Five sets of up to 40,000 rows: `addresses`, `zhwiki`, `dewiki`, `tate` with a filter, and `pypi`. Queries, seeds, page size and mixes are those of the first study. Every read is one of the real client on files of the real writer, and every ID and its order is checked. [sizing.mjs](sizing.mjs) changes the writer in memory only.

Latency is a formula, not a measurement: one new connection, ten packets in the first round trip, doubling, 300 bytes of headers for each response, and the three networks of the first study.

## Decision

Recommend a separate change that implements "excess 1" for `postingRows: "auto"` if all of these hold against `auto`:

- Bytes of the first page at most 0.90 in both mixes in at least four sets, and at most 1.00 in all.
- Bytes of all pages at most 1.00 in both mixes in all sets.
- p95 of the first page at most 1.05 in both mixes, all networks and all sets.
- The index stays within 20,000 files and its bytes within 2.5 times.

Separately, call the rule safe for each query only if no query reads over 10% more on its first page. On the development sets this fails for long searches in small alphabets, for up to 12% of the `lookup` queries, so a failure is expected. Report it for each set.

One run for each set. If a set cannot be read as planned, report that and do not replace it.
