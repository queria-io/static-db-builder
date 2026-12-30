# What partitioning results carry over to paginated search?

The useful common idea is to give each possible interval a cost and find
a path through the cut positions. The guarantees depend on what that cost
measures. A small index can still make the reader download most of a long
list to return its first page.

## Compression of sorted integers

[Ottaviano and Venturini, Partitioned Elias-Fano Indexes, §4.2](https://pages.di.unipi.it/rossano/assets/pdf/papers/SIGIR14.pdf)
compare uniform chunks with cuts that adapt to local density. For each
chunk of increasing document IDs they charge a fixed directory cost plus
the cheapest local representation (Elias–Fano, a bitmap, or no payload
for a completely occupied interval). Minimizing total bits gives a
shortest path in a directed acyclic graph. Trying all intervals takes
quadratic time. Their pruning uses monotonicity of the cost as an interval
grows and maintains windows at geometric cost thresholds. For fixed
`0 < ε < 1` they obtain a partition costing at most `(1 + ε)` times the
model optimum in linear time and space. This bound concerns the modeled
bit count. It requires properties we have not established for compressed
Parquet files, where even the choice of encoding can change with a cut.

[Pibiri and Venturini, On Optimally Partitioning Variable-Byte Codes, §3, Theorem 1](https://arxiv.org/pdf/1804.10949)
minimize total bits for a sorted sequence with a fixed charge per partition
and a choice between a pointwise code (such as Variable-Byte on gaps) and
a bitmap. They scan the cumulative difference in bit costs. An interior
run that switches encoders and switches back must save enough to pay for
two boundaries. An end run pays for one. Tracking extrema gives an exact
solution in `Θ(n)` time with constant working space when each contribution
can be computed in constant time. A block compressor can make one row's
cost depend on the other rows in its block. Even with fixed row costs,
splitting a file can save a transfer of the suffix without changing
encoders. Neither effect is captured by this switching rule.

## Moving the data

- [Aggarwal and Vitter, The Input/Output Complexity of Sorting and Related Problems](https://research.ibm.com/publications/the-inputoutput-complexity-of-sorting-and-related-problems)
  count parallel transfers of up to `P` blocks of `B` contiguous records
  per step. This distinguishes blocks from rounds. With variable compressed
  sizes and a cursor that determines which request comes next, equal block
  counts can have different transfer times. Their sorting bounds do not
  establish a page size for search.
- [Exploiting Cloud Object Storage for High-Performance Analytics, §2](https://www.durner.dev/app/media/papers/anyblob-vldb23.pdf)
  measures first-byte delay, throughput under concurrency and tail
  latency on object stores. Bulk throughput rewards many outstanding
  reads. In a prefix search, those reads can fetch data past the stopping
  point. For two serial ranges on one object separated by `g` bytes,
  merging saves time if `g / bandwidth < request delay` under a constant
  rate and delay, assuming both ranges are needed and ignoring decode.
  This calculation changes if the second read is conditional or overlaps
  the first.
- [Parquet's physical units](https://parquet.apache.org/docs/concepts/)
  distinguish compression pages from column chunks and files. An
  [optional page index](https://parquet.apache.org/docs/file-format/pageindex/)
  allows a reader to skip pages at the cost of reading metadata.
  [Arrow's pre-buffering option](https://arrow.apache.org/docs/python/generated/pyarrow.parquet.ParquetDataset.html)
  illustrates another choice, combining reads and issuing them in parallel
  at a memory cost. These are examples of reader capabilities. Check which
  requests the tested reader actually makes before crediting it with any
  savings. A page skipped during decoding saves no network bytes if the
  entire file has already arrived.
