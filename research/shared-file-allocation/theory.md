# Theory: Joint Sharding and Short-List Placement Under Fixed File Budgets

This document formalizes the unified placement and sharding problem for [issue #134](https://github.com/udus122/static-db-builder/issues/134), keeping `postingRows: "auto"` and candidate row order strictly unchanged. Every theorem, formula, and counterexample below is verified computationally against exhaustive enumeration in [`solver.mjs`](./solver.mjs) and [`solver.test.mjs`](./solver.test.mjs).

---

## 1. Problem Context and Prior Literature

Three independent studies on #131 and #134 established the empirical backdrop:
1. **Batch-cut invariance for short lists (`DECISION.md`, #135)**: Changing chunk boundaries on long lists (`df > postingRows`) rarely moves total query bytes when most queries hit short lists (`df <= postingRows`) stored in shared hash buckets.
2. **Bytes vs. latency divergence (#135, `SIZING.md`)**: Fewer bytes can increase HTTP p95 latency when extra files add serial RTT waves or exceed HTTP/1.1's 6-connection pool (`maxSockets = 6`). In `SIZING.md` (#137), applying the $k=1$ "Excess 1" rule ($B = V/H$) uniformly to both shared postings and the dictionary saved 22%–74% bytes on CJK corpora, yet regressed long `lookup` queries on small-alphabet corpora (PyPI: 32% of queries >10% worse; German Wikipedia / OurAirports: HTTP/1.1 modeled latency +36 to +46 ms).
3. **Encoded dictionary reversal (#136)**: Promoting short posting lists from shared `.rare` buckets into dedicated files sets `first_file` from `NULL` to unique integers in `.terms`. On GeoNames at threshold 82 rows, posting reads fell by 243 KB while encoded `.terms` dictionary reads rose by 426 KB — reversing the net gain (+3.41% worse).

### Relevant Literature

| Area | Key References | What Transfers / Where Static File Hosts Differ |
|---|---|---|
| Skewed list & heavy-hitter separation | Faloutsos & Jagadish (VLDB 1992); Tomasic, Garcia-Molina & Shoens (SIGMOD 1994); Aamand, Indyk & Vakilian (2019); Airphant (2021) | Isolating heavy keys protects short-key neighbors in shared hash buckets. Unlike mutable disk systems or fixed-percentage heavy-hitter thresholds, SDB writes immutable Parquet files with fixed footer overhead $H$ and an encoded dictionary that records `first_file` pointers. |
| Space vs. read-efficiency in bucket packing | Cash & Tessaro (2014); Asharov et al. (2016); Moffat & Mackenzie (2022) | Balances fixed header overhead against co-location waste. Unlike oblivious/encrypted indexes, SDB has no security-hiding lower bound, and Round 1 performs a **$k$-key parallel lookup** on `.terms` rather than a single-key read. |
| Resource allocation & greedy optimality | Federgruen & Groenevelt (Oper. Res. 1986); Martello & Toth (MCKP) | Greedy marginal allocation is globally optimal across buckets iff per-bucket returns are concave (diminishing marginal gains) and cross-bucket penalties depend solely on total slots $K$. Both conditions break when encoded `.terms` compression depends on *which* keys move or when $(B_D, B_S, S)$ share one budget $M$. |

---

## 2. System Model and Unified Objective

Fix a `contains()` index with `postingRows: "auto"` (resolved batch size $B$) and candidate order unchanged. Every long list ($df_t > B$) keeps its existing dedicated chunks and fixed file count $M_{\text{long}}$. Let $U = \{t : 1 \le df_t \le B\}$ be the set of short terms, with $n = |U|$ and row counts $d_t = df_t$.

A layout chooses three coupled decisions within total remaining file budget $M$:
1. **Dictionary shard count** $B_D \in \{1, 2, 4, \dots\}$ for `.terms`.
2. **Shared posting shard count** $B_S \in \{1, 2, 4, \dots\}$ for `.rare` shared buckets.
3. **Promoted short-list subset** $S \subseteq U$ receiving dedicated posting files (1 file each, leaving $R = U \setminus S$ in the $B_S$ shared buckets), subject to $B_D + B_S + |S| \le M$.

Let each Parquet V2+Zstd table follow the calibrated two-point affine size model:
- Dictionary `.terms`: fixed per-file header $H_D$, base total row payload $V_D$, and **encoded promotion inflation** $\Delta V_D(S) \ge 0$ caused by populating non-NULL `first_file` entries for $t \in S$.
- Shared postings `.rare`: fixed per-file header $H_S$, marginal byte cost per posting row $r_S$, and total short-list row payload $V_S = r_S \sum_{t \in U} d_t$.

A cold first-page query executes two sequential HTTP rounds:
- **Round 1 (Dictionary fan-out)**: A query with $k \ge 1$ distinct bigrams fetches the `.terms` shard for **every** bigram in parallel.
- **Round 2 (Posting fetch)**: Using the dictionary counts, SDB selects the single rarest bigram $t^*$ and fetches either its dedicated file ($H_S + r_S d_{t^*}$) or its shared bucket ($H_S + r_S \sum_{u \in R_{b(t^*)}} d_u$).

Under network profile $(\text{RTT}, \text{BW}, C_{\text{conn}}, h_{\text{wire}})$ where $C_{\text{conn}} = 6$ for HTTP/1.1 and $C_{\text{conn}} = 32$ for HTTP/2:

$$\mathcal{J}_{\text{bytes}}(B_D, B_S, S) = E_k\!\left[\text{Bytes}_D(B_D, V_D + \Delta V_D(S); k)\right] + E_t\!\left[\text{Bytes}_P(B_S, S)\right]$$

$$\mathcal{J}_{\text{time}}(B_D, B_S, S) = E_k\!\left[T_1(B_D, V_D + \Delta V_D(S); k)\right] + E_t\!\left[T_2(B_S, S)\right]$$

where $T_1$ explicitly models HTTP/1.1 connection-pool waves $\lceil R_D / C_{\text{conn}} \rceil \cdot \text{RTT}$ plus transfer time $(E[\text{Bytes}_D] + E[R_D] h_{\text{wire}}) / \text{BW}$, and $T_2 = \text{RTT} + (E[\text{Bytes}_P] + h_{\text{wire}}) / \text{BW}$.

---

## 3. Theorem 1: Multi-Key Coupon-Collector Law for Dictionary Sharding

Assume a query contains $k \ge 1$ distinct bigrams hashed uniformly across $B_D$ dictionary shards.

### 3.1 Exact Distribution of Touched Shards $R_D(B_D, k)$
Let $R_D \in \{1, \dots, \min(k, B_D)\}$ be the number of distinct shards touched. Its exact probability mass function is given by Stirling numbers of the second kind $S_2(k, r)$:

$$\Pr(R_D = r \mid B_D, k) = \frac{B_D^{\underline{r}} \cdot S_2(k, r)}{B_D^k}, \qquad E[R_D(B_D, k)] = B_D \left(1 - \left(1 - \frac{1}{B_D}\right)^k\right)$$

where $B_D^{\underline{r}} = B_D (B_D - 1) \cdots (B_D - r + 1)$.

Using the exact PMF (rather than Jensen's inequality on $E[R_D]$), the exact expected HTTP/1.1 wave count in Round 1 is:

$$E[W_1(B_D, k; C_{\text{conn}})] = \sum_{r=1}^{\min(k, B_D)} \left\lceil \frac{r}{C_{\text{conn}}} \right\rceil \Pr(R_D = r \mid B_D, k).$$

### 3.2 Exact Split Condition and Asymptotic Behavior
With total dictionary payload $V = V_D + \Delta V_D(S)$, each shard has expected size $H_D + V / B_D$, giving expected Round-1 bytes:

$$E[\text{Bytes}_D(B_D, V; k)] = \left(1 - \left(1 - \frac{1}{B_D}\right)^k\right)(B_D H_D + V).$$

**Proposition 1.1 (Exact 1-to-2 Split Threshold).** Splitting a single dictionary file ($B_D = 1$) into two shards ($B_D = 2$) reduces expected Round-1 bytes for a $k$-bigram query if and only if:

$$V > (2^k - 2)\, H_D.$$

*Proof.* $E[\text{Bytes}_D(2, V; k)] < E[\text{Bytes}_D(1, V; k)] \iff (1 - 2^{-k})(2 H_D + V) < H_D + V \iff (1 - 2^{1-k}) H_D < 2^{-k} V \iff V > (2^k - 2) H_D$. $\square$

| Distinct bigrams $k$ | Split threshold $V / H_D$ for $B_D=2$ to beat $B_D=1$ | Implication ($H_D \approx 1.5\text{ KB}$) |
|---:|---:|---|
| 1 (single-key posting) | $> 0$ | Splitting always saves bytes for single-key reads |
| 2 | $> 2$ | Needs $V > 3\text{ KB}$ |
| 4 (short typing) | $> 14$ | Needs $V > 21\text{ KB}$ |
| 6 (medium lookup) | $> 62$ | Needs $V > 93\text{ KB}$ |
| 8 (`termsPerQuery`) | $> 254$ | Needs $V > 381\text{ KB}$ |

**Proposition 1.2 (Asymptotic Regime Split).** For large $B_D \gg k$:

$$E[\text{Bytes}_D(B_D, V; k)] = k H_D + \frac{k\left(V - \frac{k-1}{2} H_D\right)}{B_D} + O(B_D^{-2}).$$

Consequently:
1. **Small-alphabet regime ($V \le \frac{k-1}{2} H_D$)**: $B_D = 1$ strictly minimizes Round-1 bytes, request count, and HTTP/1.1 + HTTP/2 latency simultaneously. Applying the single-key rule $B_D = V/H_D$ (`SIZING.md` "Excess 1") **strictly increases both bytes and requests** (explaining PyPI and German Wikipedia regressions in `SIZING.md`).
2. **High-cardinality CJK regime ($V \gg k H_D$)**: Splitting $B_D$ yields massive byte and bandwidth-time savings, up to the point where marginal payload savings balance fixed headers $H_D$, wire header overhead $h_{\text{wire}}$, and HTTP/1.1 6-connection queuing ($\Pr(R_D > 6)$).

### 3.3 Workload-Free Multi-Key & HTTP-Aware Dictionary Sizing Rule
Without query logs, SDB already knows the schema constant $k_{\max} = \text{termsPerQuery} = 8$ (from `src/plugins/engine/parquet/inverted.ts`). Evaluating the unified Round-1 latency objective $T_1(B_D, V; k)$ under a conservative reference network profile (Mobile 4G HTTP/1.1: $\text{RTT} = 80\text{ ms}, \text{BW} = 10\text{ Mbps}, C_{\text{conn}} = 6, h_{\text{wire}} = 300\text{ B}$) across $k \in \{1, \dots, 8\}$ (uniformly weighting short and long queries, plus checking worst-case latency ratio against $B_D = 1$):
- Automatically keeps **$B_D \in \{1, 2, 4\}$** on small-alphabet corpora ($V_D \le 30\text{ KB}$), guaranteeing $R_D \le 4 < 6$ (zero HTTP/1.1 second wave) and zero small-alphabet byte blowup.
- Automatically scales **$B_D \in \{32, 64, 128, 256\}$** on high-cardinality CJK corpora ($V_D \ge 150\text{ KB}$), capturing nearly all of `SIZING.md`'s dictionary savings while capping excessive HTTP/1.1 queuing when $V_D$ is moderate.

---

## 4. Theorem 2: Exact Short-List Placement with Encoded Dictionary Cost

Fix $(B_D, B_S)$ and hash assignment $h : U \to \{0, \dots, B_S - 1\}$, partitioning $U$ into buckets $U_0, \dots, U_{B_S - 1}$. Let $w_t \ge 0$ ($\sum_{t \in U} w_t = 1$) be the probability that short term $t$ is the rarest bigram read in Round 2.

### 4.1 Exact Pairwise Posting Savings
For any promoted subset $S_b \subseteq U_b$ leaving $R_b = U_b \setminus S_b$:
- Every non-empty bucket $U_b$ consumes 1 shared file if $R_b \ne \emptyset$ and 0 shared files if $R_b = \emptyset$. When $R_b \ne \emptyset$, promoting $S_b$ uses $|S_b|$ extra files; when $R_b = \emptyset$ and $|U_b| \ge 1$, promoting all keys in $U_b$ uses $|U_b| - 1$ extra files (identical to leaving 1 key in the original shared file). Thus without loss of optimality, **at least one key remains in every non-empty bucket** ($|S_b| \le |U_b| - 1$).
- Because every query still fetches exactly 1 posting file (either dedicated or shared), fixed headers $H_S$ cancel out completely. The exact posting byte saving from promoting $S = \bigcup_b S_b$ is:

$$\text{Save}_P(S; B_S) = r_S \sum_{b=0}^{B_S - 1} \sum_{\substack{\{u, v\} \subseteq U_b \\ \{u, v\} \not\subseteq R_b}} (w_u d_v + w_v d_u).$$

### 4.2 Cross-Table Encoded Dictionary Penalty
Promoting $S$ populates `first_file` for $|S|$ rows in `.terms`, changing compressed `.terms` payload by $\Delta V_D(S)$. In Round 1, a query with $k$ bigrams reads each `.terms` shard with probability $q_D(B_D, k) = 1 - (1 - 1/B_D)^k$. Therefore, the expected Round-1 byte penalty is:

$$\text{Pen}_D(S; B_D) = \bar{q}_D(B_D) \cdot \Delta V_D(S), \qquad \bar{q}_D(B_D) = E_k\!\left[1 - \left(1 - \frac{1}{B_D}\right)^k\right]$$

(and when `.terms` buckets are heterogeneous, $\text{Pen}_D(S; B_D) = \sum_{j=0}^{B_D - 1} q_{D,j} \cdot \Delta V_{D,j}(S)$).

Thus the **exact net byte gain** of promoting subset $S$ is:

$$G(S; B_D, B_S) = \text{Save}_P(S; B_S) - \text{Pen}_D(S; B_D).$$

### 4.3 Exact Optimality Conditions & Breakdown
**Theorem 2.1 (Exact Optimality Under Monotone Weights and Size-Only Dictionary Cost).**
Suppose:
1. Weights $w_t = \phi(d_t)$ are a non-decreasing function of $d_t$ (e.g., $w_t \propto 1$ or $w_t \propto d_t$),
2. $B_D$ and $B_S$ are fixed, and
3. Encoded dictionary penalty depends only on the cardinality $|S|$: $\Delta V_D(S) = \psi(|S|)$.

Then:
- Within each bucket $b$, for any fixed extraction count $m_b \in \{0, \dots, |U_b| - 1\}$, extracting the $m_b$ largest keys by $d_t$ maximizes $\text{Save}_b$.
- Marginal posting gains $\Delta_b(m) = \text{Save}_b(m) - \text{Save}_b(m-1)$ are **weakly decreasing** in $m$.
- Across all buckets, sorting all marginal gains $\Delta_b(m)$ in descending order and taking the top $K$ produces the **globally optimal subset $S^*(K)$** for every budget $K$, and maximizing $\sum_{j=1}^{K} \Delta_{(j)} - \bar{q}_D(B_D)\,\psi(K)$ over $K \in \{0, \dots, K_{\max}\}$ is **globally optimal** in $O(n \log n)$ time.

**Theorem 2.2 (When Greedy Fails).** Optimality breaks whenever any of the three assumptions fails:
1. **Non-monotone query weights** ($w_t$ not monotone in $d_t$): extracting the largest $d_t$ can be strictly suboptimal when a small $d_t$ is queried much more frequently.
2. **Key- or shard-dependent dictionary inflation** ($\Delta V_D(S) = \delta_0 \cdot |\text{touchedDictShards}(S)| + \delta_1 |S|$): the first promoted key hitting a dictionary shard pays a fixed Parquet column-chunk activation cost $\delta_0$ (switching `first_file` from all-NULL RLE to non-NULL integer pages), making $\text{Pen}_D(S)$ **submodular / concave** (non-convex in $|S|$) and coupling keys across different posting buckets that share a dictionary shard!
3. **Joint budget coupling across $(B_D, B_S, S)$**: doubling $B_S \to 2 B_S$ changes the hash assignment $h(t)$ globally, so $(B_D, B_S, S)$ must be optimized jointly over powers of two $(B_D, B_S)$ with $|S| \le M - B_D - B_S$.

---

## 5. Theorem 3: Doubling Shared Buckets vs. Promoting Dedicated Short Lists

Consider spending $K = B_S$ extra file slots when $B_S$ shared buckets currently hold $V_S = r_S \sum_{t \in U} d_t$ bytes:
- **Strategy A (Double shared buckets $B_S \to 2 B_S$, $S = \emptyset$)**:
  - Expected posting waste drops from $\frac{V_S}{B_S}$ to $\frac{V_S}{2 B_S}$ (exact expected saving: $\frac{V_S}{2 B_S}$ for every query, **zero** dictionary inflation $\Delta V_D = 0$, **zero** workload assumptions).
- **Strategy B (Keep $B_S$, promote $K = B_S$ short lists $S$)**:
  - Saves $\text{Save}_P(S; B_S)$ in postings, but pays $\bar{q}_D(B_D) \cdot \Delta V_D(S)$ in Round-1 dictionary reads.

**Corollary 3.1.** Doubling shared buckets strictly dominates promoting $K = B_S$ dedicated short lists whenever:

$$\frac{V_S}{2 B_S} > \text{Save}_P(S; B_S) - \bar{q}_D(B_D)\,\Delta V_D(S).$$

In particular, when short-list lengths are moderately uniform (no extreme outliers $d_t \gg V_S / B_S$), **spending file slots on $B_S$ (zero dictionary cost) beats promoting individual short lists**. Conversely, when a small set of heavy short lists has $d_t > H_S / r_S$, removing those outliers *and* sizing $B_S$ for the remaining payload $V_S^{\text{rem}} / H_S$ can beat pure shared-bucket doubling — **if and only if** the net saving exceeds the measured encoded dictionary penalty $\bar{q}_D(B_D)\,\Delta V_D(S)$.

---

## 6. Four Formal Counterexamples (Verified in `solver.test.mjs`)

1. **Counterexample 1 (Row Threshold $df > \tau$ Failure)**: Bucket 0 has `{40, 30}` and Bucket 1 has `{80, 1}` ($w_t \propto d_t$, $K = 1$). A row threshold picks `80` (saving proportional to $2 \cdot 80 \cdot 1 = 160$), whereas bucket-aware allocation picks `40` (saving $2 \cdot 40 \cdot 30 = 2{,}400$, **15× larger**).
2. **Counterexample 2 (Dictionary-Blind Reversal — GeoNames Mechanism)**: With $B_D = 2$, $k = 4$ ($\bar{q}_D = 0.9375$), promoting 3 short lists saves 180 B/query in postings but adds $\Delta V_D = 320\text{ B}$ to `.terms` (penalty $0.9375 \times 320 = 300\text{ B}$), causing a **net +120 B/query regression**. Our dictionary-aware solver returns $S = \emptyset$ (net 0) and beats the dictionary-blind allocator.
3. **Counterexample 3 (Small-Alphabet Dictionary Over-Splitting — `SIZING.md` PyPI Mechanism)**: With $V_D = 12\text{ KB}$, $H_D = 1.5\text{ KB}$, $k = 8$ on Mobile 4G HTTP/1.1 ($80\text{ ms} / 10\text{ Mbps}, C_{\text{conn}} = 6$), `SIZING.md` ($B_D = V_D/H_D = 8$) reads $E[R_D] = 5.25$ shards ($15.75\text{ KB}$ bytes, $\Pr(R_D > 6) = 6.97\% \implies 99.1\text{ ms}$ total Round-1 latency) vs. $B_D = 1$ ($13.5\text{ KB}$ bytes, 1 request, $91.0\text{ ms}$ total Round-1 latency). At $V_D = 24\text{ KB}$ ($B_D = 16$), $\Pr(R_D > 6)$ jumps to $49.7\%$, raising Round-1 latency by $+35.6\%$. Splitting **strictly worsens both bytes and latency**.
4. **Counterexample 4 (Joint Budget Coupling & Shard-Step Non-Convexity)**: Under total budget $M = 8$ files, fixing $(B_D, B_S) = (2, 2)$ and greedily spending 4 slots on dedicated files is strictly beaten by the exact joint solver rebalancing to $(B_D, B_S, |S|) = (2, 4, 2)$ (or $(4, 4, 0)$ when $\delta_0$ per-shard dictionary activation is non-zero).
