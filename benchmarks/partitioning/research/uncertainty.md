# Choosing boundaries before the workload is known

The closest cost model in this review comes from inspection scheduling.
The choice of how to protect against a wrong workload comes from robust
physical design. They answer different questions. Below, the reductions
to posting lists are our deductions. None of the cited sources evaluated
SDB, and the [minimax derivation](minimax.md) needs its own proof.

## A stopping rank as an undetected event

Take the [ordered list model](../model.md). A nonempty prefix ends at
the required candidate T. Let J count sequential files fetched and b_J
be the last row fetched. With a constant charge h per file and c per
row, no pruning, retained data and no speculation,

    paid cost = c T + h J + c (b_J - T).

For a fixed distribution of T independent of the layout, c E[T] is
unavoidable. The remaining expectation is exactly an inspection cost
plus a linear penalty for discovering the event late. Time in this
analogy counts rows. There need be no literal clock or machine failure.

- [Weiss, Optimal Periodic Inspection Programs for Randomly Failing
  Equipment (1963), §§1–2](https://nvlpubs.nist.gov/nistpubs/jres/67B/jresv67Bn4p223_A1b.pdf)
  studies periodic inspection with replacement for general failure laws.
  Optimizing within periodic schedules is a tractable restriction. Its
  optimum need not be best among unrestricted schedules. This is the
  distinction between selecting a batch size and selecting all cuts.
- [Viscolani, A Note on Checking Schedules with Finite Horizon (1991),
  §2, eqs. 1–2 and pp. 206–207](https://www.numdam.org/item/RO_1991__25_2_203_0.pdf)
  states the inspection count and detection loss objective and gives
  finite-horizon examples in which the continuous inspection-density
  formulation lacks an optimum. A finite set of feasible integer
  partitions always has a minimum if nonempty. In SDB, include the
  probability mass at the end when lookahead fails. A smooth density
  can hide that point mass.
- [Moothedath, Champati and Gross, Energy Efficient Sampling Policies
  for Edge Computing Feedback Systems (2021), eq. 3, Propositions 1
  and 3](https://arxiv.org/pdf/2109.09474)
  trade sample count against waiting time. Under their exponential
  event law, an optimized first sample followed by periodic samples
  has no advantage over the optimized periodic schedule. Their offset
  is at least one period. SDB's short first block followed by longer
  blocks is outside that restriction. Even independent candidate hits
  at fixed probability give a waiting time for K+1 successes, generally
  not a memoryless time until one event. A finite tail and clustering
  further weaken the analogy.

A useful local test follows directly. Given that a block ending at b
is reached, let q be the conditional probability of stopping by a
proposed interior cut x. Splitting saves c(b−x) when the suffix is
skipped, and costs one extra h otherwise. The expected improvement is

    q c (b−x) − (1−q) h.

For h positive this favors the cut precisely when q exceeds
h / (h + c(b−x)). With no evidence about q, the sign can flip. This
explains why the same rule can help early readers and hurt traversal.
It is a comparison of two specified layouts with all other costs held
fixed. It does not justify greedy insertion of many cuts. With compression
replace the expression by the whole file cost minus the prefix file cost
minus (1−q) times the suffix file cost, recompressing each variant.
A shared physical file or speculative fetch of the suffix can invalidate
even that correction.

## Why doubling is plausible but its usual bound does not transfer

[Chrobak, Kenyon, Noga and Young, Incremental Medians via Online Bidding
(2008), Theorems 1–2 and §2](https://arxiv.org/pdf/cs/0504103)
establish tight competitive ratios of 4 for deterministic bidding and
e in expectation for randomized bidding in the general unknown-threshold
problem. Each bid is paid in full until one reaches the threshold.
Refetching every prefix from row one at a price proportional to its
length would match that accounting. Incremental scans pay only for
new files. With endpoints 4 and 8 and T=5, restarting reads 12 rows,
retaining the first block reads 8. Request charges change both totals.
The bidding lower bound cannot rule out a better SDB schedule.

There is a practical analogue in [pymonetdb, Result set batch size,
Batching behavior](https://pymonetdb.readthedocs.io/en/latest/batchsize.html#batching-behavior).
The driver grows fetches by doubling up to a prefetch limit and can
align them to a requested stride. That policy operates on result rows
with a server cursor. SDB requests candidate rows from fixed files.
Separate the build decision about file boundaries from the reader
decision about issuing adjacent reads concurrently. Doubling both can
compound overfetch.

## Which uncertainty should the designer protect against?

1. [El Gebaly and Aboulnaga, Robustness in Automatic Physical Database
   Design (2008), eq. 1 and §§4.2, 5](https://ashraf.aboulnaga.me/pubs/edbt08robust.pdf)
   distinguish sensitivity to cost-estimation errors from generalization
   to changed queries. Their advisor uses a stressed cost estimate and
   diversity of index-column prefixes as proxies. Those column prefixes
   are unrelated to the beginning of a posting list. Test compression
   prediction on fixed requests separately from moving the stopping
   ranks under a fixed cost model. A single observed regression cannot
   identify which assumption failed.
2. [Mozafari, Goh and Yoon, CliffGuard, extended report, pp. 3–7,
   Algorithm 2 and eqs. 6–7](https://barzanmozafari.com/files/papers/cliffguard_report.pdf)
   minimize worst cost over a workload neighborhood. Its radius encodes
   the amount of drift to guard against. Their discrete database setting
   uses sampled neighbors as a proxy, with acknowledged sampling bias.
   Here a grid of page limits and continuation rates only supports a
   claim about that grid. For a nondecreasing prefix cost, minimizing
   absolute worst cost over every stop reduces to optimizing a full scan.
   This can ignore first-page performance entirely.
3. [Pascoal and Resende, Minmax Regret Robust Shortest Path Problem
   in a Finite Multi-Scenario Model (2014), eqs. 1–4 and Lemma 1](https://www4.inescc.pt/wp-content/uploads/RR_6_2014.pdf)
   compare a path to the best path in each scenario and minimize the
   maximum additive loss. A cut graph fits when each scenario assigns
   path-independent additive edge costs. Zero worst regret requires a
   common optimum. Relative loss instead divides by each scenario's
   positive reference cost. A bound relative to an ideal prefix can be
   conservative if the ideal violates the file budget. A bound relative
   to auto measures regression risk and says nothing about optimality.
4. [Trummer and Koch, Approximation Schemes for Many-Objective Query
   Optimization (2014), §4, Algorithm 3 and Theorem 6](https://arxiv.org/pdf/1404.0046)
   distinguish weights from hard bounds and refine a Pareto approximation
   to certify a bounded weighted objective under their plan-cost model.
   For an additive cut graph, keep nondominated cost vectors at the same
   endpoint and file count if the continuations are identical. A cheaper
   prefix can never lose its componentwise advantage after adding the
   same suffix. With shared files, caches or a partially issued window,
   the state must include what affects future reads. No polynomial
   bound on the number of retained vectors follows here.

## A decision rule and its limits

First enforce correctness, file and output budgets. Keep the incumbent
if feasible. Choose a comparison objective explicitly. If the goal is
a bounded loss across unknown stops, use the prefix ratio under the
stated model. If query frequencies are reliable, use expected cost
subject to explicit regression limits on important scenarios. Never
choose the uncertainty set after seeing which layout wins.

A pointwise inequality C(s) ≤ r B(s) for every modeled scenario carries
over to expectations under any common mixture by summation. A measured
mean inequality for one mixture does not imply the converse. Even a
perfect model certificate needs an error margin. If modeled costs
satisfy that inequality and both actual costs lie between (1−ε) and
(1+ε) times their models for every scenario, with 0 ≤ ε < 1, the
actual ratio is bounded by r(1+ε)/(1−ε) for positive baselines. Mean
absolute error cannot supply that uniform ε. Retain the physical
replay and independent holdouts even after proving the model result.
