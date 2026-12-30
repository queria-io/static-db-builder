# Physical design for a reader that can stop early

A logical boundary is useful only if it changes the work the reader
does. Decide separately where a posting list can stop,
which chunks occupy a physical object, and which requests the client
issues together. A change to any one can change the value of the others.

This review follows nine primary studies. Their units of cost differ.
The calculations below are deductions for SDB. The papers do not
establish an optimal SDB batch size.

## What should be grouped together?

- [Yang et al., Qd-tree, §2.1, equation 1 and problem 1](https://www.microsoft.com/en-us/research/wp-content/uploads/2020/06/qdtree-sigmod20.pdf#page=3)
  maximize tuples skipped across a workload, subject to a minimum
  block size. Without a size constraint, one row per block can look
  ideal to a skipping metric. For SDB, use the query set to estimate
  which blocks are unnecessary. Keep candidates in result order and
  price a smaller block using actual file overhead and request cost.
  A predicate-based reordering could break cursor order.
- [Sudhir et al., Pando, §§4–6, especially p. 2322](https://www.vldb.org/pvldb/vol16/p2316-sudhir.pdf#page=7)
  maintain several logical partition trees over a single set of physical
  blocks. Their greedy merge considers query co-access and the resulting
  records scanned. They show that intersecting block sets after a merge
  can introduce a read even for a query that previously skipped both
  blocks. SDB uses different routing, but the lesson is concrete. Replay
  the lookup after changing file assignments. For two keys with stable
  routing and a cache that fetches a shared file once, charge the union
  of their read events. When hashing or pruning changes, even those
  events need to be recomputed.
- [Li, Yiu and Chan, PAW, §III-A, definitions 1–2 and problem 1](https://cloudray8580.github.io/papers/ICDE2022.pdf#page=3)
  minimize the worst average size of intersected partitions among
  future workloads within a specified distance of historical queries.
  They match range endpoints with bounded deviations and constrain how
  often historical queries can be matched. This limits the kinds of
  drift covered. A small edit to a substring can change the rarest gram
  entirely. For SDB perturb the observed stopping ranks, continuation,
  filter values and query weights directly. Include an explicit unseen
  query scenario and report which shifts are outside the evaluation.

## How many bytes will a cut save?

- [Kuschewski et al., BtrBlocks, §3.1 and figure 2](https://www.cs.cit.tum.de/fileadmin/w00cfj/dis/papers/btrblocks.pdf#page=4)
  sample short runs spread across a chunk to preserve local dependence
  and estimate encoding quality. Their example takes ten runs of 64
  values in a 64,000-value chunk. They compare candidate encodings.
  SDB needs to predict the compressed size of a particular
  interval including its footer. Sample contiguous runs in posting order
  across common and rare lists, including first blocks and short tails.
  Encode several candidate lengths with the real writer. Compare signed
  errors for prefixes and tails on held-out lists before using a size
  surrogate. The paper's sampling fraction has no guarantee here.
- [Zeng et al., An Empirical Evaluation of Columnar Storage Formats, figure 10 and discussion on p. 156](https://www.vldb.org/pvldb/vol17/p148-zeng.pdf#page=9)
  compare Parquet scans with and without Zstd across storage tiers.
  Their single-threaded example shrinks 34 MB to 25 MB but observes
  slower scans on fast storage, and identifies separate metadata and
  data reads on S3. Smaller payload alone cannot predict elapsed time.
  Count actual metadata requests. A whole-file GET already includes
  its footer. Charge separate footer latency only on paths that fetch
  it separately.
- [Zeng et al., F3, §5.1 and figure 4](https://people.iiis.tsinghua.edu.cn/~huanchen/publications/f3-sigmod26.pdf#page=7)
  separate the logical row group from a byte-sized I/O unit so writers
  can flush independently as columns fill. This motivates estimating
  compressed bytes at logical candidate boundaries. The F3 mechanism
  depends on its file format. In SDB, retain standard Parquet files and
  consider packing several boundaries only where a supported read path
  can exploit them or the whole packed file is cheaper to fetch.

## How much should be read ahead?

- [Durner, Leis and Neumann, AnyBlob, §§2.3–2.5, figure 8](https://www.durner.dev/app/media/papers/anyblob-vldb23.pdf#page=5)
  identify 8–16 MiB as a cost and throughput compromise on their
  S3 setup with hundreds of concurrent requests. This concerns bulk
  transfer under parallel load. A cold first page may have only one
  useful outstanding read. Measure time to first byte and throughput
  at the intended concurrency, separately for warm and cold connections.
- [Ginter and Leis, Active Data Lakes, §5, figure 7](https://www.vldb.org/pvldb/vol19/p1372-ginter.pdf#page=9)
  start fetching an entire native DuckDB file in 8 MiB requests when a
  proxy sees the initial HEAD. They observe a 17-fold improvement over
  the default 36-thread setup on a full lineitem scan with a prewarmed
  object and separate machines in one availability zone. This is a
  useful stress case for full traversal. For a finite page, trace the
  bytes issued before the stop is known, including unused concurrent
  chunks, and the peak live buffers. A static host cannot assume such
  a proxy.
- [Duwe et al., The Five-Minute Rule for the Cloud, §4, equations 2–6](https://www.vldb.org/cidrdb/papers/2025/p4-duwe.pdf#page=4)
  derive an infrastructure cost crossover using request volume, read
  latencies by object size, cache miss rate and capacity costs. They
  exclude operating and engineering costs. The objective is monetary.
  For SDB, track client hits, CDN hits and origin reads separately.
  A CDN hit still transfers a response to the browser. If only one
  client trace is observable, label origin costs unknown.

## A local test for merging or splitting

Condition on reaching A. Assume two serial reads, first A then optionally
B, stable demand, no overlapping work, cold files, and equal metadata
outside the pair. Let q be the conditional probability that B is needed
during the chosen horizon. Let L be fixed seconds per request, v the
constant transfer rate in bytes per second, and a, b and m the measured
sizes of A, B and their merged representation. Then

    separate = L + a/v + q (L + b/v)
    merged   = L + m/v
    merge if q > (m - a) / (v L + b)

For two ranges in the same object with gap g, m = a + g + b if the
reader can request one contiguous range. At q = 1 this recovers
g < v L. At q = 0 even touching ranges waste b bytes if merged.
For independent files use the newly encoded m, which can change with
footer duplication and compression. For bytes alone set L = 0.
For a purely illustrative v L = 64 KiB, b = 16 KiB and g = 4 KiB,
the time threshold is 0.25 and the byte threshold is 1.25. A merge can
save time while always spending more bytes.

Given an interval for q, the difference is affine, so checking both
ends suffices under these assumptions. If the sign changes, retain both
candidates for scenario evaluation. For sequential first-page search
without speculation, q is the ratio of the two block reach probabilities
when the denominator is positive. With parallel speculation it is the
probability of issuing the second transfer that matters for bytes.
Parallel wall time requires a separate model. Greedy pairwise choices
have no global guarantee under a file cap or changing routing.

## Implications for the current experiment

[The builder](../../../src/plugins/engine/parquet/inverted-build.ts)
samples up to 256 rows by hash across the table. [The writer](../../../src/plugins/engine/parquet/planner/write.ts)
reserves dedicated files for lists that fit the remaining slots.
[The reader](../../../src/plugins/engine/parquet/planner/reader.ts)
fetches a dedicated posting file as a whole. Its hash lookup can use
ranges only when the layout and reader support them. The
[page loop](../../../src/plugins/engine/parquet/contains.ts) doubles
its read window up to 32 chunks. A change in chunk size therefore
changes the speculative byte budget too.

For a candidate layout, compare sequential demand against actual
requests on the same files, then hold the read policy fixed and vary
the layout. Compare dedicated and shared files separately. Include
the unchanged baseline with identical budgets. The
[HTTP measurements](../http/README.md) establish loopback behavior.
They cannot identify the ideal size of read windows on a CDN,
the benefit of HTTP range merging or a cache hit rate. Test these as
separate hypotheses before attributing a speedup to a split.
