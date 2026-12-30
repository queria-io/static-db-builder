# Assigning short posting lists to shared files

## A matching objective from broadcast scheduling

Condition on a cold lookup that fetches exactly one whole posting file.
Let key i have access probability p_i and fixed payload length z_i.
The probabilities sum to one. A group G has probability P_G and length
Z_G, the sums over its members. With a common header H, K available
files, known routing and unchanged metadata, expected bytes are

    H + Σ_G P_G Z_G.

[Bertossi and Pinotti, §2, equation 1](https://cecs.uci.edu/~papers/ipdps06/pdfs/1568974423-IPDPS-paper-1.pdf#page=2)
study items sent cyclically over equal-rate channels, once per cycle.
A listener arriving at a uniform random time waits half the cycle on
average. Their objective is exactly half the sum above excluding H.
The same partition minimizes both objectives under these assumptions.

[Ardizzoni et al., Theorems 1, 4, 6 and 7](https://www.cs.unibo.it/~bertossi/TC-0238-0704.pdf)
give an O(K N log N) algorithm for N equal-length items. Unequal integer
lengths give an NP-hard problem even for two channels and a strongly
NP-hard problem for variable K. Their two-channel algorithm takes
O(N Z) time for total length Z. Byte units can make Z very large.

- With equal lengths, sort keys by decreasing popularity. For fixed group
  counts, an exchange puts the most popular keys in the smallest groups.
  An optimal partition into contiguous runs of the sorted keys exists.
  With equal access probabilities the same argument swaps the roles of
  length and popularity. Sort by decreasing length instead.
- With both quantities variable, sorting by p_i / z_i and considering only
  consecutive groups is a heuristic. Bertossi and Pinotti use this order in
  §3. Zipf experiments do not certify optimality on measured search traces.

## A baseline for hash placement

The following bounds are deductions for the model above. Let
D = Σ_i p_i z_i. Assume a fixed workload independent of the chosen hash
and collision probability 1/K for each distinct pair. Each query pays
for its own key and, in expectation, one Kth of all other payloads.

    E_hash[bytes] = H + D + (Z - D) / K
    optimum >= H + max(D, (Σ_i √(p_i z_i))² / K)

The second term in the maximum follows by Cauchy–Schwarz within each
group, then across groups. This is a diagnostic for possible savings
under additive lengths. An individual deterministic hash can do worse
than its expectation. No independence between all keys is required.

If p_i = z_i / Z, the lower bound becomes H + max(D, Z/K).
The expected hash cost is then at most (2 - 1/K) times the optimum.
The objective excluding H reduces to Σ_G Z_G² / Z, the sum of squared
machine loads up to scale. [Alon et al., Example 2 and Theorem 1.1](https://web.math.princeton.edu/~nalon/PDFS/aawy2.pdf)
give an approximation scheme for that scheduling objective. This
special case requires access probability proportional to bytes.
A term appearing in many documents need not be the rarest gram chosen
by the reader. For arbitrary popularity, an almost certain lookup of a
tiny key can collide with a huge cold key. Isolating the tiny key in one
of two files can beat the expected hash cost by an unbounded factor.

## What an alternative hash must pay for

[Talwar and Wieder, §1.2 and Theorems 1.1–1.2](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/hballs.pdf)
place each weighted item in the lighter of two randomly sampled bins.
Their bounds concern the spread of bin loads under distributional
conditions on weights. They do not bound lookup-weighted bytes on a
fixed set of compressed postings. Compare maximum file size and the
weighted mean separately.

[SicHash](https://arxiv.org/abs/2210.01560) stores each key's selected
hash function in a retrieval structure. It solves collision-free
assignment. The transferable idea is to make the chosen location known
before the first payload request. In SDB, compare the cost of recording
a choice in the dictionary with that of probing two files. A smaller
bucket can lose its advantage if routing inflates every dictionary read.

For the [SDB writer](../../src/plugins/engine/parquet/planner/write.ts),
separate existing dedicated chunks from keys still competing for
shared slots. Measure the actual recompressed size of each changed
bucket and the changed dictionary. Fixed additive z_i is an approximation
when compression crosses keys. If a request needs several keys, charge
the probability of their union for a shared file fetched once. If the
reader fetches ranges, reuses cached objects or issues repeated GETs,
replay the physical trace before comparing alternatives.
