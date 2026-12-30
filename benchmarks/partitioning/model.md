# What is optimal for a page?

## One ordered list

Number candidates from 1 to n in the requested output order. Verification
can reject a candidate. For K > 0 let T be the position of verified match
K+1, or n if it does not exist. The extra match proves there is another
page. Exactly K matches still require exhausting the list. Take T = 0
for an empty list.

Assume independent whole files, one per contiguous block, a cold client,
no speculation or pruning, and a sequential reader that keeps the buffer.
Block i starts at a_i and costs s_i compressed bytes. Its transfer
indicator is exactly 1[T >= a_i]. By linearity, with metadata M,

    E[bytes] = E[M] + sum_i s_i Pr(T >= a_i).

No independence of matches is needed. Use 1 in place of s_i to count
data requests. For full traversal every nonempty block contributes.
For page j replace K+1 by jK+1 in T. With independent continuation
probability p, charge cumulative cost increments at weights p^(j-1),
stopping at the last page. If continuation depends on the results,
average over joint histories instead.

## What can frequency tell us?

For known n and total verified count m > K the tight rank bounds are

    K+1 <= T <= n-m+K+1.

Place all matches first or last to attain them. Evaluate the cumulative
step cost at the endpoints to bound bytes. For m <= K both endpoints
are n. If only average selectivity across searches is known, substituting
the average count is unsound. Without counts the safe endpoints are
min(n,K+1) and n. For unknown query weights on a known support, take
the minimum lower and maximum upper cost over queries. Point masses
attain the extremes when those placements are possible.

Example from [the tests](oracle.test.mjs): eight candidates, four hits,
K=2, at most two files, two bytes overhead plus one byte per row.
With hits first the best first file ends at 3 and costs 5. With hits
last it ends at 7 and costs 9. The wrong early cut in the latter case
costs 12, worse than a single 10-byte file. A mean hit rate alone does
not identify the optimum.

## When can a single size compete?

For independent lists with fixed routing, write C_l(b) for the expected
cost of size b on list l, including its weight. Let O_l be the minimum
over all legal partitions of that list without a global budget.
For a globally feasible b, if C_l(b) <= r O_l for every list, summing
proves an r bound even against a budgeted variable solution. This is a
sufficient condition, testable on small lists. A common minimizer among
fixed sizes alone gives equality against per-token fixed sizes if feasible.

A structural example: every candidate matches, only the first page is
requested, each file costs h + c*n bytes for n rows with positive
h and c, and metadata is invariant. Size K+1 attains the lower bound
of one header and min(n,K+1) rows on every nonempty list if there are
enough files. For full traversals with the same costs, one file per list
wins. Without such assumptions there is no universal constant across
arbitrary costs and budgets. For example, take two length-n lists with
K=1 and a budget of three files. One list matches immediately and the
other is exhausted. Any common fixed size must leave both unsplit.
A variable plan can cut the first at 2. With unit header, unit row cost
on the first and 1/n per row on the second, equal weights give a ratio
(n+3)/5. Even with identical row costs the ratio diverges if the
exhausted list has probability 1/n.

Per-token fixed sizes can also beat a common size by an unbounded
factor. Take n lists of even length n, all rows matching, K=1, unit
headers and rows, and a budget of 3n/2 dedicated files. A common size
must leave every list whole. Give one list probability 1-1/n and
size 2, leaving the others whole. That uses 3n/2-1 files and costs
3(1-1/n)+(n+1)/n in expectation versus n+1.

## Oracle under additive costs

Use zero-based half-open intervals in [oracle.mjs](oracle.mjs). For
a file [a,b), set w(a,b) = Pr(T > a) times its compressed size.
Use infinity for illegal intervals. With D(0,0)=0 and unreachable
states infinite, the last cut gives

    D(b,f) = min over a < b of D(a,f-1) + w(a,b).

This takes O(F n²) transitions for F file counts with precomputed costs.
The small test implementation copies endpoint arrays. Enumeration checks
all 2^(n-1) cut sets for n > 0. Combine the exact-count tables by taking
the minimum of previous[u] + D_l(n,f) for each u+f within budget, with
query weights applied once. Reserve fixed metadata files first. A file
spent on one list may prevent a better cut on another. These tables
assume disjoint files and no effects on routing or other lists' costs.

## Physical reads in #130

- [contains](../../src/plugins/engine/parquet/contains.ts) looks up all
  grams, stops if a gram is absent and scans the rarest list with a
  deterministic tie break. Verify the entire substring in candidate
  order. A filter directory costs reads too. Remove pruned blocks from
  the reachable sequence and condition on filter values and routing.
- [The writer](../../src/plugins/engine/parquet/planner/write.ts) can
  pack several keys into a hash bucket. For a cached file needed by
  either A or B, the probability is Pr(A union B), not their sum.
  With eviction, retries or uncached reads count every transfer anew.
  For transfer count N_f and constant payload s_f, expected data bytes
  are sum_f s_f E[N_f]. For ranges sum actual response lengths instead.
  Changing cuts can change the packing, sizes and cache history together.
- Each finite page starts with buffered rows, then fetches windows of
  1, 2, 4, up to 32 chunks at once. A stop in chunk 2 can fetch chunk 3.
  Count the window on issue, even if later rows go unused. The next page
  can consume the extra match without reading another file. Reach now
  depends on earlier boundaries, so a fixed interval weight can fail.
- Track requests separately from dependency rounds. For serialized
  windows a simple link estimate is rounds times RTT plus bytes divided
  by throughput. Decode work is the sum of measured decoder CPU per
  invocation. Peak memory is the maximum simultaneous live compressed
  buffers, decoded rows, cache and scratch space, not their cumulative
  allocation. Overlap requires a critical path for wall time. The
  experiment measures local end-to-end time and process high-water RSS,
  without isolating decoder CPU or reader-only memory.
