# Plan for the third study: one cost for bytes, requests and round trips

Committed before any data set of the group `unseen` in [datasets.mjs](datasets.mjs) was downloaded. Only HTTP headers were read, to see that the files exist.

## Question

Smaller files save bytes and can still be slower, and shorter lists can make the dictionary larger. Can one cost explain both and choose the size of blocks, shared files and the dictionary?

## Cost

A page costs, in bytes, **J = Σ over rounds of (bytes of the round + D · ⌈files / C⌉)**. D is what a connection carries during one round trip. C is the number of files a client reads at once: six with HTTP/1.1, no limit with HTTP/2. The bytes include the manifest, the dictionary and the filters.

D is a property of networks, not of data: 100 KB for 80 ms at 10 Mbps, 250 KB for 20 ms at 100 Mbps, 50 KB for 200 ms at 2 Mbps. We use 100 KB.

## Rule under test: "round trips"

H is the fixed part of a file and r the bytes of a row, both from two samples of the table.

1. **Shared files and dictionary** as in [SIZING.md](SIZING.md): H bytes of rows in each. They are read together, so splitting them costs no round while at most C are read.
2. **Dictionary reads.** A search reads at most six dictionary files, those that hold most of its pairs. A seventh would cost D with HTTP/1.1. Every row is checked against the text, so any subset of the pairs gives the right result.
3. **Blocks of long lists.** The best block for bytes holds about H bytes of rows, the best for time about D when H is small beside it. We take the middle, √(H·D), to the nearest power of two rows. Being off by the same factor from both is the choice with the smallest worst factor.

"excess 1" is step 1 alone and "excess 1, six files" is steps 1 and 2. They show what each step adds and decide nothing.

## Development

Eight sets that earlier studies had used, three of them with ten columns. We tried D of 100 and 250 KB, fixed blocks of 128 to 1,024 rows, limits of 3, 4 and 6 dictionary files, half and twice the dictionary files, and thresholds of 0.5, 2 and 4 times H/r for files of their own. The rule comes from the cost above. Half of H in each dictionary file or four files instead of six read fewer bytes on some sets, and we did not adopt either.

## Data, queries and measures

`kowiki`, `ruwiki` and `streets` with up to 40,000 rows and a title, `met` and `nga` with 15,000 rows and ten or more columns, `met` with a filter. Queries, seeds, page size and mixes are those of the first study. Every read is one of the real client on files of the real writer, and every ID and its order is checked. The writer and the client are changed in memory only.

Time is a formula on warm connections: J divided by the bandwidth, with 300 bytes of headers for each response, for three networks and both protocols. After the evaluation, measure one set against a server with 80 ms and a shared 10 Mbps, to see how far the formula holds.

## Decision

Recommend "round trips" for `postingRows: "auto"` if all of these hold against `auto`, in both mixes:

- Bytes of the first page at most 1.00 in all sets and at most 0.90 in at least four.
- Bytes of all pages at most 1.00 in all sets.
- Mean and p95 of the time of the first page at most 1.00 in all sets, networks and protocols.
- The index stays within 20,000 files and its bytes within 2.5 times.

Report the share of queries that read over 10% more or take over 10% longer. On the development sets up to 60% of the queries read over 10% more bytes, because blocks are longer, and up to 3% were over 10% slower. The rule is therefore not better for each query and we do not expect it to be.

One run for each set. If a set cannot be read as planned, report that and do not replace it.
