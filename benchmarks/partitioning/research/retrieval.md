# Which retrieval results can guide a cut?

The closest work optimizes four different choices. One can change the
encoding of a block, the block boundaries, the evidence used to reject
candidates, or the state carried into the next page. They can produce
similar timing gains for different reasons. Compare cuts with the other
three choices held constant first.

This focused review extends the [compression baseline](../literature.md).
It follows references on posting partitions, query cost and next-page
retrieval, with implementation reports for exact substring search and
object storage. The mathematical results below apply to the authors'
objectives. The SDB applications are proposals.

## 1. What is the objective of a variable block?

[Wang et al., MILC, §5, Eq. 1 and Theorem 1](https://www.cs.purdue.edu/homes/csjgwang/pubs/VLDB17-MILC.pdf#page=5)
optimize space for sorted integers with a common bit width within each
block and explicit skipping information. A single outlier can widen every
entry. Their dynamic program tries suffixes of a prefix. For their
representation a split argument bounds the necessary block length by
twice the number of skip bits per block. With 80 bits this gives a
160-element search bound, so their bounded search takes linear time.
The bound depends on how the split changes the base, width and skip
entry. A Parquet writer can change dictionary, compression and footer
costs together. In SDB a maximum considered length is a search restriction
unless an analogous inequality is proved for the actual cost.

[Mallia et al., Faster BlockMax WAND with Variable-sized Blocks, §3,
Eqs. 1–2 and Theorem 3.1](https://pages.di.unipi.it/rossano/assets/pdf/papers/SIGIR17A.pdf#page=4)
fix the number of blocks and minimize the sum of block length times
maximum impact. For a given sequence this differs from total score
overestimation by a constant. Theorem 3.1 has both multiplicative and
additive terms for the envelope cost. It gives no such bound on query
latency or even relative excess above the true score sum. Safe skipping
comes independently from maintaining a valid upper bound. A literal
substring query in ID order has no ranked heap threshold. An analogous
reason to skip a block is a proof that no row in it can match a required
gram or filter. A low predicted hit probability cannot authorize skipping.

[Ottaviano, Tonellotto and Venturini, Optimal Space-time Tradeoffs for
Inverted Indexes, §§3–4 and training details](https://pages.di.unipi.it/rossano/assets/pdf/papers/WSDM15.pdf#page=4)
hold boundaries and the access strategy fixed. They choose one encoder
per block using estimated block access frequency times decode cost,
plus a query cost independent of that choice. Their relaxed multiple-choice
knapsack can match or beat the constrained optimum in modeled time
while exceeding the space budget by up to the largest block encoding.
They smooth unseen block frequencies in training. Two cautions for SDB
follow. A hard host cap cannot tolerate even one excess file. And counts
observed under one partition cannot simply be assigned to new blocks
when cuts change the read windows. Preserve candidate ranks and replay.

## 2. What should a cursor save?

[Mackenzie, Petri and Moffat, Efficient Query Processing Techniques
for Next-Page Retrieval, §4, Table 3](https://jmmackenzie.io/pdf/mpm22-irj.pdf#page=15)
combine first-page work with the conditional cost of answering a second
request. For ranked top-10 retrieval on three collections, their safe
Method 3, retaining extra state from scoring, slightly beat both eager
and deferred baselines for second-page probabilities around 4–20%.
This was an empirical crossover on their workloads. Their heap and
score bounds solve a different problem from retaining a verified row
and unread buffer in an ordered scan.

For SDB, derive the crossover anew. Suppose A costs d more on the first
page and saves s on the incremental second page versus B in the same
units. If both have a second page and d,s > 0, A wins on two-page
expectation exactly when p > d/s. If d exceeds s, even certain continuation
does not repay it. With more pages use every incremental difference
weighted by the probability of reaching its page. A session ending
after the first page still pays for speculative transfers.

[Long and Suel, Three-Level Caching for Efficient Query Processing,
§§5–6](https://research.engineering.nyu.edu/~suel/papers/level.pdf#page=6)
study caching term-pair intersections or projections in addition to
results and individual lists. A pair can be frequent but redundant
when another projection already covers its use. For SDB, charge a shared
transfer by the marginal change in the physical request trace. Distinguish
a retained cursor buffer from cross-query reuse. The [HTTP runs](../http/README.md)
allowed connection reuse while starting fresh clients, so they cannot
estimate a warm result cache benefit.

## 3. Are we fetching the wrong candidates?

[Yang, Wang and Li, Cost-Based Variable-Length-Gram Selection,
§5, Fig. 8](https://ics.uci.edu/~chenli/pub/sigmod08.pdf#page=7)
use a sampled corpus and a query workload to estimate how changing
the gram dictionary affects list processing and verification separately.
Their filter bounds concern edit distance. The distinction between the
two costs survives for exact substring search. A common gram in many
rejected rows can be expensive even if each resulting file is small.
Changing gram lengths also changes the routed list, requiring a new
rank trace. Varying gram length and varying file length are separate
experiments.

[Zoekt's design, Positional trigrams](https://github.com/sourcegraph/zoekt/blob/main/doc/design.md#positional-trigrams)
describes selecting two trigrams and checking their offsets. These
positional constraints can reduce candidate verification. Document
membership alone loses order, multiplicity and distance. Even correctly
spaced endpoints leave any uncovered middle unchecked. Compare the
extra positional list reads with the cost of the payloads actually
avoided. The [SDB reader](../../../src/plugins/engine/parquet/contains.ts)
already fetches rows from a single rarest-gram list, so rejecting a row
after reading it cannot refund the transfer.

[GitHub's code search report, footnote 3](https://github.blog/engineering/architecture-optimization/the-technology-behind-githubs-new-code-search/)
describes false positives from unrelated gram occurrences, saturation
of follow masks, and sparse variable-length grams selected at indexing
and query time. This is implementation evidence for a second design
axis. Before adding block summaries, measure how often they rule out
an entire unopened file and charge the summaries themselves. Retain
exact verification, including a path for short queries that lack longer
grams. Neither code search design supplies a bound on SDB page bytes.

## 4. Which unit actually travels?

[ClickHouse, Building high-performance full-text search for object storage,
sections on dictionary blocks and embedded posting lists](https://clickhouse.com/blog/clickhouse-full-text-search-object-storage)
describes sparse dictionary lookup and different representations for
short and long lists. In two reported collections, 94.5% and 90.2% of
distinct tokens occurred in at most six rows. The cutoff came from
memory layout. It describes distinct tokens, not query traffic. SDB
carries payload columns in postings. Embedding a few full rows could
inflate every dictionary read. Measure the change in dictionary and
shared bucket bytes even for queries whose own boundaries stay fixed.

## Implications for a general rule

1. For unfiltered queries exactly one gram long, every candidate is
   verified by construction under the same normalization. The first
   stop is min(n, K+1). For longer strings or filters, collect the
   ordered ranks of verified hits, including exhaustion. Use no
   dataset labels. Estimate query weights separately from document
   frequencies.
2. Under the current first-page window schedule, with no pruning and
   one file per chunk, let B_j end window j in candidate coordinates.
   B_0 is zero. For n > 0 the first window is certain. Window j costs
   the sum of its payloads times Pr(T > B_{j-1}) in expectation, since
   all its chunks start together. A cut between chunks 2 and 3 cannot
   change the first-page decision to fetch either when the first and
   third endpoints are fixed. It can still change compression or a later
   page. Evaluate window endpoints before refining their internal cuts.
3. Validate the predicted savings against physical requests after packing.
   The [replication](../http/README.md) found fewer first-page bytes
   with a short first block for addresses, but this alone cannot isolate
   the contribution of altered bucket packing. To identify the mechanism,
   compare a fixed routing and dedicated-file replay with the final
   packed build. Record metadata, bytes fetched beyond the stopping
   rank, blocks never used, and buffered hits consumed on later pages.
   Keep any default decision separate from this diagnostic.
