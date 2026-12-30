# Bounding the worst prefix without a query distribution

This is a derivation for a restricted model. We make no priority claim.
See [inspection scheduling](uncertainty.md) for a related objective.

## What can a guarantee mean?

No partition strictly improves every case. With positive fixed cost per
file and identical per-row cost, a full traversal favors one file.
Returning a single page with T < n favors a boundary at T. For a fixed
file count even moving the first cut earlier can hurt. A stop just past
the new boundary can incur a second file where the old plan needed one.
If request cost is unbounded, that ratio approaches two. Thus even a
10% pointwise latency guard across all serial request costs can forbid
any earlier first cut (for an original first cut of at least two).

There are two different comparisons.

1. For a given file count, minimize the largest ratio to the cost of
   reading exactly the necessary prefix in one file. This is a lower
   bound even if no legal partition attains it. It compares to a
   different ideal for each stop.
2. Limit regressions relative to an implementable incumbent at each
   stop. This is a separate constraint. Without it, reducing the first
   ratio can still hurt a specific query relative to the incumbent.

## From cost to cuts

Assume a fixed ordered candidate list of length n, m nonempty chunks,
whole-file reads, one independent file per chunk, no pruning or eviction,
an invariant per-file charge H >= 0 and row cost c > 0. Exclude common
metadata. For n >= 2 every possible paginated first stop lies in
2..n, since a cursor needs a second verified match even at limit one.
All these ranks can occur across unrestricted hit patterns. Empty and
singleton lists have no choice of cuts. Set h = H/c.

A group is either a single file or the files issued simultaneously.
On a fresh first page without pruning the group widths are fixed:
1, 2, 4, 8, 16, then 32 repeatedly, truncated at m. Let j count files
through the current group, a be the preceding group's last row and b
the current group's last row. Whenever a < T <= b the paid payload
in row equivalents is j*h + b. The worst ratio within this group is
at t = max(2,a+1), provided t <= b. Thus the upper bound for a trial
ratio r is

    b <= floor(r * (h + t) - j*h).

Reserve one row per remaining file, so b <= n - (m-j). A group of d
files requires b >= a+d. The first singleton ending at row one is
always allowed because no search can stop there. There is no missing
charge: the next group pays cumulatively for that first file too.

[The solver](minimax.mjs) chooses the largest allowed b at every
step. For a window it spreads interior endpoints evenly. All choices
inside the same window have identical first-page cost in this model.
They can differ on later pages and after compression.

### Feasibility proof

The upper endpoint is nondecreasing in a. Relative to any feasible
schedule, suppose greedy reached at least as far after the preceding
group. Its upper bound is then at least the feasible schedule's endpoint.
It must also have room for d files. The reserve from the previous group
leaves that room. For a >= 1 the ratio bound less a is nondecreasing
because r >= 1. The feasible schedule therefore certifies enough space
under that bound as well. The first group starts at zero in both
schedules and is handled directly. By induction greedy reaches n
whenever feasible. Every emitted endpoint passes the inequalities, so
success also implies feasibility.

For sequential reads only, the code also supports pointwise constraints
relative to fixed size B. For each pair of overhead g and factor f >= 1,
intersect the upper bound with

    k = ceil(t/B)
    b <= floor(f * (k*g + min(n,k*B)) - j*g).

This bound is nondecreasing but stepwise. If greedy gets stuck at a,
any other complete schedule must cross a at some file j' >= j, by
prefix dominance up to that point. Its earliest possible stop in that
file is at most a+1, and its cumulative overhead at least j*g. The
same bound would forbid crossing. This argument uses unit group width.
The implementation does not combine these guards with speculative windows.

Feasibility is monotone in r. Bisection starts with lower bound 1 and
safe upper bound m+n (the fixed layout satisfies the guards). In real
arithmetic each step halves the interval. One pass costs O(m(1+G))
with G guards and O(m) output. The implementation uses doubles and up
to 60 steps. There is no claim of exact floating-point arithmetic.
[Tests](minimax.test.mjs) compare all partitions of the specified count
for n=2..14, B=1..n and h in {0, 0.5, 2, 16}. Sequential and guarded
solutions matched in 832 cases, and window solutions in 416 more,
within 1e-8. Guards with f=1.1 at h and h+100 allowed no earlier first
cut on that grid. In 160 of 416 unguarded cases, issuing windows on
sequential cuts exceeded the sequential optimum. This last comparison
changes the reader, so it does not prove a better window solution exists
in all 160 cases.

## Known probabilities give a different problem

With stop probabilities p_t, expected sequential cost is the weighted
sum of batch completion times: row t receives weight p_t and completes
at the end of its batch. This connects to [list batching](https://arxiv.org/abs/0904.1002)
but the online unit-job competitive ratio concerns an unknown number
of jobs and the unweighted sum. Here n is known and the unknown is
which prefix matters. For an exact known distribution use
[the earlier DP](../model.md). For fixed first-page window sizes
replace each edge by a whole group and require enough rows for every
file in that group. Charge its reach probability times the cost of
all group members. For arbitrary compressed costs a group can require
another optimization over internal cuts.

[Krishnan and Vitter, Optimal Prediction for Prefetching in the Worst
Case, introduction](https://www.ittc.ku.edu/~jsv/Papers/KrV98.worst-case-prefetchingOfficial.pdf)
explain why an omniscient zero-miss predictor is a poor ratio comparator
in their pure prefetch model. Here the denominator is positive because
we charge transferred data. Never divide by an ideal zero delay for a
page served from a buffer. The empirical check uses cumulative costs.

## Limits

The proof covers first-page data bytes under the affine model. Serial
request delay can enter H in equivalent bytes at a fixed rate. Parallel
rounds do not cost one delay per member. Page resets, compressed payloads,
shared files, filter directories and dictionary reads break the reduction.
Neither unknown query frequencies nor selecting the query after seeing
the layout can defeat a bound that holds for every modeled stop. Changing
the physical cost model can. Actual traces must still be compared.
