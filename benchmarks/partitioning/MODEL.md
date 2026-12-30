# Cost model for partitioned posting lists

How should a static host split the candidate lists of a substring search into files, when readers take the results page by page? This page states the model, what follows from it and where it stops. [model.mjs](model.mjs) implements it and `test/partitioning.test.mjs` checks every claim marked "tested". [DECISION.md](DECISION.md) has the measurements and the decision.

In short:

- With a fixed cost H for each file and a cost r for each row, blocks of about H/r rows never read more than twice the bytes of a reader that knows in advance where to stop. When H/r is integral this attains the sharp all-prefix bound below. This needs no knowledge of the workload.
- A looser bound can permit logarithmically many files, as in the example below.
- A constant stopping hazard can justify repeating one block length. Frequency and average selectivity do not tell whether that holds.
- Bytes and latency pull apart. On a warm connection a round trip costs as much as 94 to 250 KB in our scenarios, so latency alone asks for far larger blocks than bytes do.

## Setting

A list has n candidates in result order, at positions 0 to n - 1. It is cut at 0 = a₁ < a₂ < ... into blocks, one immutable file each. `size(a, b)` is the size of the file with candidates a to b - 1. The linear form is H + r(b - a), where H covers the Parquet header and footer. A search reads one list, that of its rarest token, and verifies each candidate against the text.

A page shows K matches and has to know if there are more. T is the position of the (K+1)th verified match, or n if there is none. The jth page stops at the (jK+1)th match. A block is needed exactly when a ≤ T.

## Earlier work

| | Partitioned Elias-Fano ([Ottaviano and Venturini, 2014](https://pages.di.unipi.it/rossano/assets/pdf/papers/SIGIR14.pdf)) | Variable-Byte ([Pibiri and Venturini, 2020](https://arxiv.org/abs/1804.10949)) |
|---|---|---|
| Objective | Least total space of one list | Least total space of one list |
| Cost of a block | Fixed cost F plus the smallest of three encodings | Fixed cost F plus the smaller of a point-wise code and a bit vector |
| Assumptions | Cost is known in constant time and does not shrink as a block is extended | The bits of a value do not depend on the partition |
| Algorithm | Shortest path in a graph with an edge for each block, pruned to geometric cost classes | One pass that switches encoder once the gain covers the fixed cost |
| Guarantee | At most 1 + ε times the optimum. Linear time for constant ε | Optimal in Θ(n) time and O(1) space |

Both minimize space. Each block counts once, whether it is read or not, and lists do not compete for anything. Neither paper has a stopping position, a request or a limit on the number of blocks.

What carries over:

- The shortest path view. Give block [a, b) the weight Pr(T ≥ a) · size(a, b). The dynamic program is the same. If size is monotone under inclusion, the weight does not shrink as a block is extended at either end, because Pr(T ≥ a) falls with a. This suggests pruning. We have not established the approximation guarantee for these weights or monotonicity for actual Parquet sizes. We use the O(n²) program.
- The Θ(n) algorithm does not. It needs two encoders with point-wise costs, and here there is one encoder and a cost that depends on the position.

Related ideas elsewhere: skipping within lists balances block overhead against wasted decoding ([Moffat and Zobel](https://typeset.io/pdf/self-indexing-inverted-files-for-fast-text-retrieval-3vnhhwdjid.pdf)). Object storage work adds the round trip, which favors few and large requests ([Airphant](https://arxiv.org/abs/2112.13323v1), [Durner et al.](https://vldb.org/pvldb/vol16/p2769-durner.pdf)). In external memory the block size is given by the device. Here it is the decision, and a request plays the part of a seek. We cite these three for context and rely on none of their results.

## Baseline

With independent files, a cold cache and one block read after another:

**E[bytes] = metadata + Σᵢ size(aᵢ, aᵢ₊₁) · Pr(T ≥ aᵢ)**

A block is read when the search has not stopped before it, and expectation is linear. Nothing is assumed about how matches are spread or how T depends on the text. A full scan has T = n and pays for every block. Tested against a simulated reader on empty, short, sparse, front-loaded and end-loaded lists.

Several queries that read the same list combine into one distribution of T, weighted by how often they occur. Popularity scales the cost of a list but does not move its best cuts, as long as files are free.

## Frequency and selectivity are not enough

Take n = 1,000, K = 20 and 21 matches, with H = 700 bytes and r = 20 bytes.

- All matches at the front: T = 20. The best plan cuts after row 21 and reads 1,120 bytes. The uncut list reads 20,700.
- All matches at the end: T = 999. The best plan has no cut.

Both lists have the same frequency, the same selectivity and the same number of pages. The cost of the uncut plan relative to the front-loaded optimum grows without limit as n increases. A rule needs either the distribution of T or a guarantee that holds for every T. Tested.

## Bounds without a workload

Assume H,r > 0, independent files, serial reads and no speculation.
For a nonempty list let t = min(n, T + 1) be the required prefix length.
The ideal data cost is H + rt. An empty list needs no posting file.
We bound all t from 1 to n. This includes every paginated stop, but
also t = 1, which is impossible for K ≥ 1 and n > 1. An upper bound
still applies to the smaller set. A lower bound need not.

### Uniform upper bound

For integer block length b, the ratio is at most

    max((H + rb)/(H + r), 1 + H/(rb)).

At the start of block m the reader pays at most m(H + rb), while the
ideal pays H + r + (m - 1)rb. The ratio of these linear functions of m
is monotone or constant. Its supremum over m ≥ 1 is the larger of its
value at 1 and its limit at infinity. The last block can only be shorter.
This also implies the weaker bound 1 + max(μ, 1/μ) for μ = rb/H.

Choose b = round(1 + H/r). Since H/r < b < H/r + 2, both terms are
strictly below 2. When H/r is integral the terms coincide at 1 + H/(H+r).
Rounding can lose that sharper bound. For H = 7, r = 3, n = 30 and T = 27,
b = 3 costs 160 bytes versus 91 ideal, a ratio above 1.7. Tested.

### All-prefix lower bound

For every fixed 1 < ρ < 1 + H/(H+r), sufficiently long lists admit
no deterministic partition meeting ρ for all prefixes. Write h = H/r
and let x_i be the end of file i, with x_0 = 0. At the first row of
each file the constraint is

    x_i ≤ ρ(h + x_(i-1) + 1) - ih.

Taking equality without integer rounding gives an upper bound by
induction. Its solution is A i + B(1 - ρ^i) where A = h/(ρ-1) and
B = ρ(A-h-1)/(ρ-1) > 0. This sequence has a finite maximum, so it
cannot cover arbitrarily long lists. For integral h the uniform choice
therefore attains the best worst-case ratio across all lengths and
prefixes. We do not claim sharpness for nonintegral h or randomized cuts.

For a fixed page limit the lower bound can fail. With K = 20, h = 35,
a first block of 56 and later blocks of 37 have first-block ratio at
most 91/56. At the start of block m ≥ 2 the ratio is at most
(72m + 19)/(37m + 18), below 72/37 and hence below 71/36.
The test checks all eligible stops for n = 1,000.

**Fewer files.** The same recurrence gives the fewest files for a larger factor, using integer floors. Once the recurrence escapes the linear regime, the endpoints grow geometrically. For n = 100,000, H = 700 and r = 20:

| Partition | Files | Worst factor |
|---|---:|---:|
| 36 rows each | 2,778 | 1.97 |
| Longest blocks within 2.1 | at most 60 | 2.1 |
| Longest blocks within 2.5 | at most 16 | 2.5 |
| 36, 72, 144, ... rows | 12 | below 2.55 |

This matters because the number of files is limited. A uniform rule that has to double its size until the files fit moves μ away from 1, and its worst factor grows with it.

**Same rounds, fewer bytes.** `contains()` reads 1, 2, 4, ... blocks at a time. The simulator instead doubles the row target for variable blocks. With this policy, blocks of b, 2b, 4b, ... rows match the cumulative rows of uniform blocks per first-page round while both schedules double. The growing blocks do it with one file in each round, so they need fewer headers. This comparison assumes no filter and ends when either cap binds. Keeping the stock block-count policy on growing files would fetch 7b rather than 3b rows by round two on a sufficiently long list.

## When one length is optimal for a known workload

If the chance h to stop at the next position is constant, the rest of the list looks the same after every block, so on a long list the best partition repeats one length. For small h it is close to

b* = √(2H / (r·h))

Uniform cuts waste H/b on headers and about r·b·h/2 on rows past T, both per row. The square root is where the two are equal. A length off by a factor x raises this waste by (x + 1/x)/2: 6% for √2, 25% for 2, 74% for √10. If the hazards of an index lie within a factor of 100, the ideal lengths lie within a factor of 10, and one length in the middle keeps the waste within 1.74 times the least. This is why one size can compete with one for each token. Tested for h = 0.02.

The hazard is not constant in practice. No search stops within the first K rows. If every candidate matches, T = K exactly and a single cut after K + 1 rows is best. After clustered matches the hazard drops. Continuing to the next page with probability q leaves about (1 - q)/K stops for each match.

## Where additive costs stop

| Effect | Still a sum over blocks? |
|---|---|
| Filter directory that skips blocks | Yes. Replace the weight by Pr(T ≥ a and block [a, b) has a wanted value), which depends on the block alone. Longer blocks are skipped less often. |
| Several tokens | Yes, as long as cuts do not change which list is read. The other tokens only add dictionary reads and thin out the matches. |
| Repeated searches of a list with a cache | Yes without a filter. Replace T by the largest T of the session. |
| Short lists that share a file | No. A read pays for the neighbours, and a second token in the same file is free. |
| Reading ahead | No. A block is read when the first block of its round is needed, so the cost depends on earlier cuts. |
| Requests | Yes, with size 1 for each block. |
| Rounds, latency | No. Blocks of one round wait together. |
| Peak memory | No. It is a maximum over rounds. |
| Decoding | Yes, about linear in the rows read. |

Doubling reads fetch at most 2m - 1 blocks where m are needed, until 32 are read at once. Blocks of H/r rows then stay within 4 times the ideal instead of 2. Tests show instances where the additive optimum is not optimal for this reader.

**Latency.** If every block took its own round, a round trip would act as RTT × bandwidth extra bytes in H, and the bounds above would hold for time with this larger H. That is 250 KB for 20 ms and 100 Mbps, 150 KB for 60 ms and 20 Mbps, and 94 KB for 150 ms and 5 Mbps. With rows of 25 bytes, the break-even block has thousands of rows. Most lists are shorter, so on latency alone they should not be cut. Rounds grow logarithmically until the cap of 32 files, then linearly in remaining files. No partition minimizes bytes and latency together, and the exchange rate between them is a choice. New connections start slowly and make large first files less attractive than this formula says.

## Exact optimum and the file budget

For additive costs, best(a) = min over b of Pr(T ≥ a) · size(a, b) + best(b) finds the optimum. It agrees with an enumeration of all 2ⁿ⁻¹ partitions for up to 11 rows with arbitrary sizes. For costs that are not additive only the enumeration is exact.

A limit on the total number of files couples the lists. The exact answer is a knapsack that takes, for each list, the least cost for each number of files. A common price λ for a file separates the lists again: add λ to every block and raise it until the files fit. This only finds plans on the lower convex hull, and tests show budgets where a better plan exists. With a price, popularity matters, because a file of a list that is read often pays for itself sooner. Without knowledge of popularity, blocks that grow are the safer way to save files, since their bound holds for each list on its own.

## Limits

- H and r come from a sample. Real sizes can depart from linearity as compression changes. If the size lies between H + r₁L and H + r₂L, the bounds grow by at most r₂/r₁.
- The bounds cover posting files. The manifest, the dictionary and shared files of short lists come on top. When they dominate, cuts hardly matter.
- Optimal means least worst-case bytes against the ideal reader. It says nothing about latency, and a rule that knows the workload can be better on it.
- Browser caches, HTTP headers, compression in transit and competing requests are outside the model.
