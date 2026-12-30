# First-page bounds with a fixed number of files

Once a list has m dedicated files, where should the cuts go? Extend
the [sequential model](../partitioning/MODEL.md) to the first page of
[the current reader](../../src/plugins/engine/parquet/contains.ts).
It requests windows of 1, 2, 4, 8, 16 and then up to 32 files at a
time. Assume a cold cache, no pruning and cost H + rL for a file of L
rows. Write h = H/r in row units. Ignore common metadata.

For n ≥ 2, the required prefix length t ranges from 2 through n.
Even a one-row page needs to check for a second match. Compare the
cumulative cost to h + t, the cost of one file ending exactly at t.
Minimize the worst ratio over these stops for exactly m nonempty files.

For example, take 12 rows, four files and h = 2. Uniform endpoints
3, 6, 9, 12 cost 15 units at t = 4 because the second window fetches
two files. That gives a worst ratio of 15/6. Endpoints 5, 6, 8, 12
reduce the worst ratio to 20/11, at t = 9. They cost more at t = 2.
Minimizing the worst ratio does not improve every stop.

## Why the greedy feasibility check works

Suppose the preceding windows cover a rows. A window of d files brings
the cumulative count to j files and the covered prefix to b rows.
Its cost jh + b is paid in full for every stop in (a,b]. The smallest
possible stop there is s = max(2,a+1), if s ≤ b. For a trial ratio R ≥ 1
the following bounds require enough rows for this window, reserve a row
for every remaining file and enforce the ratio.

    a + d ≤ b ≤ min(n - (m - j), floor(R(h + s) - jh))

A singleton first file contains no eligible stop, but still satisfies
the bound since R ≥ 1 and j = 1. Its cost carries into the next window.

Take the largest allowed b each time. The upper bound never decreases
as a grows. By induction, greedy therefore reaches at least as far as
any feasible schedule, provided there is room for d files. The previous
reserve ensures that room under the first upper bound. For the second
bound, once a ≥ 1, subtracting a leaves a nondecreasing function of a
because R ≥ 1. If a feasible schedule has room, greedy has room too.
All schedules start with a = 0. Thus greedy reaches n exactly when a
feasible layout exists. Interior cuts are ties within each window.

[The solver](windows.mjs) bisects R in [1,n] for up to 60 steps.
Even reading everything costs at most nh + n. Each pass takes O(m)
time and space. The argument uses exact arithmetic. [Tests](windows.test.mjs)
compare floating-point results with all partitions for n = 2..14,
every file count and four overheads, within 1e-8.

    node --test benchmarks/placement/windows.test.mjs

This bound excludes shared buckets, compression changes, latency and
later pages. A page reset can make an interior cut matter. The solver
is a research reference and does not change the builder or reader.
