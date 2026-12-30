# Theoretical Model: Inverted-List Partitioning for Paginated Substring Search on Static File Hosts

This document addresses the theoretical foundations of [issue #131](https://github.com/udus122/static-db-builder/issues/131):

> How should a static file host partition inverted lists for paginated substring search? Under what assumptions can one batch size per index compete with per-token sizes or variable boundaries?

All formulas, counterexamples, exact small-instance oracle comparisons, and dynamic-programming identities in this document are mechanically verified by [`model.mjs`](./model.mjs), [`verify.test.mjs`](./verify.test.mjs), and [`analyze.mjs`](./analyze.mjs) (`node --test research/posting-partitioning/verify.test.mjs`).

---

## 1. Literature Review and Extension to Static-Host Columnar Search

### 1.1 Partitioned Elias-Fano Indexes (Ottaviano & Venturini, SIGIR 2014)

- **Setting**: In-memory / RAM-resident inverted index of sorted monotone integer docID sequences $S[0, n)$ from a universe $[0, u)$, supporting random access and `nextGEQ` for boolean conjunctions and ranked retrieval.
- **Representation**: Two-level layout. Level $L_2$ concatenates contiguous blocks $S_1, \dots, S_m$; Level $L_1$ stores fixed metadata of $F = O(\log u)$ bits per block (endpoints / upper bounds and bit pointers). Each block $S_i$ is shifted by subtracting $u_{i-1}+1$ and encoded with whichever of three encoders uses fewest bits:
  1. Elias-Fano (quasi-succinct: $\approx 2 + \lceil \log_2(u_i / b_i) \rceil$ bits per integer),
  2. Characteristic bit-vector ($u_i$ bits, optimal when dense),
  3. All-ones run ($0$ payload bits when $b_i = u_i$).
- **Objective**: Minimize total **storage bits** $\sum_{i=1}^m (C(S_i) + F)$ of the entire list. Query stopping probabilities do not enter the objective; every block has equal weight $1$.
- **Algorithm and Guarantee**:
  - Uniform partitioning (`b = 128` integers) is $O(n)$ to build and simple, but breaks natural docID clusters.
  - Optimal partitioning reduces to a shortest path in a complete weighted DAG $\mathcal{G}$ on $n+1$ vertices with edge cost $C(i, j) + F$, which takes $\Theta(n^2)$ naively.
  - **Sparsified DAG DP**: Building on Ferragina et al. (2009), Ottaviano & Venturini prune $\mathcal{G}$ using two parameters $\varepsilon_1, \varepsilon_2$ (retaining edges of cost $\le F/\varepsilon_1$ and quantizing cost thresholds by powers of $(1 + \varepsilon_2)$). With $\varepsilon_1 = \varepsilon_2 = \varepsilon / 3$, the sparsified DAG has $O(n \log_{1+\varepsilon_2}(1/\varepsilon_1))$ edges and yields a **$(1 + \varepsilon)$-optimal** partition in $O(n \log_{1+\varepsilon}(1/\varepsilon))$ time and $O(n)$ space.
- **Key Assumptions**:
  1. Block cost $C(i, j)$ is **non-decreasing** in $[i, j)$ and **computable in $O(1)$ time** from endpoints $(i, j, S[i], S[j-1])$.
  2. Per-partition overhead $F$ is a **small constant** in bits (tens of bits).
  3. Total cost is **strictly additive** across blocks with **uniform weight $1$** (space objective, not expected prefix-read objective).
  4. Practical caveat noted by Pibiri & Venturini (2020): although asymptotically $\Theta(n)$ for fixed $\varepsilon$, the hidden constant $\log_{1+\varepsilon}(1/\varepsilon)$ is large (e.g., $\approx 118.6$ at $\varepsilon = 0.03$), making build time noticeable.

### 1.2 On Optimally Partitioning Variable-Byte Codes (Pibiri & Venturini, arXiv:1804.10949 / IEEE TKDE 2020)

- **Setting**: Same two-level sorted docID sequence compression problem, choosing per partition between a **point-wise encoder** $E$ (such as Variable-Byte, Elias $\gamma/\delta$, or Golomb) for sparse regions and a characteristic bit-vector $B$ for dense regions.
- **Objective**: Exact minimization of total storage bits $\sum_{i=1}^m (\min(E(S_i), B(S_i)) + F)$.
- **Key Structural Assumption (Point-Wise Cost)**: $E$ is *point-wise*—the number of bits to encode element $S[k]$ depends solely on its d-gap, not on the size or universe of the partition containing it. Thus $E(i, v) - E(i, k) = E(k, v)$, and the cumulative gain function
  $$g(i) = \sum_{k=0}^{i-1} \bigl[E(S[k]) - B(S[k])\bigr]$$
  decomposes additively per element.
- **Algorithm and Guarantee**: Single-pass streaming algorithm tracking *dominating points* (extrema of $g$ separated by threshold $T = F$ at list ends and $2F$ internally, where switching back and forth pays $2F$). Proved **exact** (Lemma 1 & Theorem 1) in **$\Theta(n)$ time and $O(1)$ space**, improving VByte space by $\approx 2\times$ while preserving SIMD decoding throughput.
- **Why It Does Not Directly Transfer to SDB**:
  1. **Non-point-wise block sizes**: SDB writes Parquet V2 + Zstd files (`src/plugins/engine/parquet/planner/write.ts`). Zstd's LZ77 sliding window + FSE/Huffman entropy tables and Parquet's per-column dictionary/RLE/delta encoding are strongly **non-point-wise**: the compressed size of row $k$ depends on every preceding row in its file, and measuring true $s(a, e)$ requires encoding the block rather than $O(1)$ arithmetic.
  2. **Non-uniform block weights**: SDB optimizes **expected paginated transfer and latency** (where block $i$ is weighted by its survival probability $\Pr(T \ge a_i)$), not unweighted total storage space.
  3. **Macroscopic per-file overhead**: In PEF/Opt-VByte, $F$ is $O(\log u)$ bits ($\sim 8\text{ B}$). On a static HTTP host, each dedicated Parquet file carries a multi-kilobyte fixed footprint $F$ (Parquet Thrift footer, schema, column metadata, Zstd frame headers, HTTP/TLS framing) **plus** a request/latency penalty **plus** a scarce host file-count slot (e.g., Cloudflare Workers Assets `maxFiles = 95,000`).

### 1.3 Extension to External Memory, Request Latency, Compression, and Remote Columnar Reads

| Dimension | Classical IR Compression (PEF / Opt-VByte) | External Memory (Aggarwal-Vitter DAM/PDM) | Static File Host Columnar Postings (SDB) |
|---|---|---|---|
| **Primary unit of I/O** | Cache line / memory word (64 B) | Fixed disk block $B$ (4–64 KiB) | Variable-size static Parquet object $s_i$ (whole-file GET on bundled hosts; optional HTTP Range on object storage) |
| **Per-transfer fixed cost** | ~0 ns (RAM) | Seek / page I/O $\approx 0.1\text{–}10\text{ ms}$ | Network RTT $\approx 15\text{–}200\text{ ms}$ + Parquet footer $F \approx 1\text{–}4\text{ KiB}$ + HTTP headers |
| **Parallelism** | Single-thread SIMD / branchless decode | $D$ independent disks (PDM) | Browser HTTP/1.1 (6 conns/origin) or HTTP/2 multiplexed streams; SDB caps at `maxParallel = 32` |
| **Posting payload** | 4-byte docID (+ freq/pos) | docID or tuple | **Full projected table row** (normalized text column + return columns + `g` + `sdb_rank`), so marginal row cost $c \approx 20\text{–}500\text{ B/row}$ (10–100× larger than docIDs) |
| **Compression behavior** | Point-wise or closed-form $O(1)$ bit cost | Usually uncompressed or fixed-page | Columnar Parquet V2 + Zstd: fixed footer $F$ plus sub-linear marginal cost $s(b) \approx F + c b^\gamma$ ($\gamma \in (0.7, 1]$) |
| **Host structural constraints** | RAM / disk size | Disk blocks $N/B$, cache $M$ | Global `maxFiles` budget (e.g., 95,000 on Workers Assets), `maxFile` (25 MiB), `maxReadBytes` (64 KiB default), `range: false` on bundled static hosts |
| **Objective** | Total index size (all blocks weight 1) | I/O count $\Theta(N/B)$ or $\Theta(\log_B N)$ | Multi-objective: first-page bytes, full-scan bytes, sequential rounds / latency, file count, manifest size |

**Why SDB's `contains()` behaves differently from docID-only inverted indexes**:
1. **Inline payload amplification**: In `src/plugins/engine/parquet/contains.ts`, a `contains()` index (without `select`) stores the full row payload inside every posting batch so the client can verify `spell(row[col]).includes(wanted)` and return complete rows without a second round trip to a primary-key table. Consequently, reading 1,000 false-positive candidates transfers tens to hundreds of kilobytes—making early stopping dramatically more valuable than in docID-only indexes.
2. **Whole-file vs Range hosts**: On hosts with `range: false` (Cloudflare Workers Assets, `local()` bundled), every chunk is a standalone `.parquet` file fetched completely. Even on `range: true` hosts (R2, S3, GCS), SDB's `batchPlan` keeps whole-file reads for posting batches (`src/plugins/engine/parquet/planner/optimizer.ts`) because scattered byte ranges incur extra HTTP round trips and require storing Parquet footers in `manifest.json`.
3. **Why current `postingRows: "auto"` under-performed on Aozora in `dced768`**: In `src/plugins/engine/parquet/inverted-build.ts`, `"auto"` writes a single 256-row sample, computes `bytes = file_size_bytes / count`, sets `batch = floorPow2(min(4096, targetBytes / (10 * bytes)))`, and doubles until the file budget fits. This formula:
   - conflates fixed footer overhead $F$ with marginal per-row cost $c$ (at $n=256$, $F/256$ is tiny, so short titles like Aozora yield small `bytes`, driving `batch` up to 256 even when a 20-match page needs far fewer rows);
   - scales linearly with `targetBytes` (64 KiB) rather than with the actual trade-off $\sqrt{F \cdot \mathbb{E}[T] / c}$ (which scales with $\sqrt{F/c}$, not $1/c$!).

---

## 2. Single-List Cold-Cache Baseline Model

### 2.1 Formal Definitions

Consider a single n-gram token $t$ with an ordered candidate posting list $L$ of length $N = \text{df}(t) \ge 0$, indexed by 1-based candidate positions $1, 2, \dots, N$ in the configured `order`.

- **Partition**: For $N \ge 1$, a legal partition $\mathcal{P} = (B_1, \dots, B_m)$ splits $\{1, \dots, N\}$ into $m \ge 1$ contiguous non-empty blocks with start positions
  $$1 = a_1 < a_2 < \dots < a_m \le N, \qquad e_i = \begin{cases} a_{i+1} - 1 & i < m \\ N & i = m \end{cases}, \qquad b_i = e_i - a_i + 1.$$
  For $N = 0$ (empty list / absent token), $m = 0$ and $\mathcal{P} = ()$.
- **Compressed block size**: Let $s_i = s(a_i, e_i) > 0$ be the compressed byte size of the independent Parquet file storing block $B_i$. As an analytical surrogate, we distinguish:
  - *Affine model*: $s(a, e) = F + c \cdot (e - a + 1)$, where $F > 0$ is fixed Parquet/Zstd container overhead and $c > 0$ is marginal compressed bytes per row.
  - *Concave (sub-linear) compression model*: $s(a, e) = F + c \cdot (e - a + 1)^\gamma$ with $\gamma \in (0, 1]$, reflecting improved Zstd/dictionary compression on larger blocks.
- **Query verification and stopping position $T$**: Given a query $q$ whose rarest token is $t$, let $V(q) \subseteq \{1, \dots, N\}$ be the set of candidate positions whose row satisfies `spell(row[col]).includes(spell(q))` (and any `where` predicate). For a first-page request of size $K \ge 1$:
  - **Paginated search (`page(q, { limit: K })`)**: To set `hasMore` accurately without an extra round trip (`src/plugins/engine/parquet/contains.ts`, lines 109–113), the client scans until it finds the **$(K+1)$-th verified match** (leaving it buffered for page 2), or exhausts the list. Thus the stopping position is
    $$T = \begin{cases} 0 & \text{if } N = 0, \\ V_{(K+1)} & \text{if } |V(q)| \ge K + 1, \\ N & \text{if } |V(q)| \le K \text{ and } N \ge 1, \end{cases}$$
    where $V_{(r)}$ is the $r$-th smallest element of $V(q)$.
  - **Unpaginated search (`search(q, { limit: K })`)**: Stops at $V_{(K)}$ (or $N$ if $|V(q)| < K$).
  - **Full traversal**: Every candidate must be verified, so $T = N$ identically.

### 2.2 Exact Sequential Transfer Formula

**Proposition 1 (Baseline Cold-Cache Sequential Cost).** Under independent block files, cold cache, sequential reads (`width = 1`), and query-independent per-query metadata overhead $M$ (manifest + dictionary lookup bytes), block $B_i = [a_i, e_i]$ is fetched if and only if $T \ge a_i$. Therefore, by linearity of expectation over the query distribution:
$$\mathbb{E}[\text{bytes}(\mathcal{P})] = M + \sum_{i=1}^{m} s_i \, \Pr(T \ge a_i), \qquad \mathbb{E}[\text{requests}(\mathcal{P})] = R_0 + \sum_{i=1}^{m} \Pr(T \ge a_i).$$

*Proof.* Define indicator $I_i = \mathbf{1}[T \ge a_i]$. Because scanning proceeds sequentially through blocks $B_1, B_2, \dots, B_m$ and terminates as soon as candidate position $T$ is inspected:
- If $T < a_i$, then $T \le e_{i-1}$, so the scan terminates inside or before $B_{i-1}$ and never fetches $B_i$ ($I_i = 0$).
- If $T \ge a_i$, then $B_1, \dots, B_{i-1}$ contain at most $a_i - 1 < T$ candidates, so the $(K+1)$-th match cannot have been reached yet and $B_i$ must be fetched ($I_i = 1$).
For $N = 0$, the sum is empty and cost equals $M$. Taking expectations of $M + \sum_{i=1}^m s_i I_i$ gives the result. $\square$

**Extension to multi-page traversal with continuation probabilities**: Let $p_r = \Pr(\text{session requests page } r)$ for $r = 1, 2, \dots$ (with $p_1 = 1$; e.g., geometric continuation $p_r = q^{r-1}$ for $q \in [0, 1]$). Let $T_r$ be the stopping position required to complete page $r$ (the $(rK + 1)$-th match, or $N$ if fewer exist). Under sequential reads where previously fetched blocks remain buffered in the cursor state (so each block is transferred at most once per session), block $B_i$ is fetched during the session iff the user visits some page $r$ with $T_r \ge a_i$. For independent user stopping depth $D \in \{1, 2, \dots\}$ with $\Pr(D \ge r) = p_r$, the effective survival weight of position $a_i$ is simply:
$$S_{\text{eff}}(a_i) = \Pr(T_D \ge a_i) = \sum_{r \ge 1} \Pr(D = r) \Pr(T_r \ge a_i),$$
which preserves the exact additive form $\mathbb{E}[\text{bytes}] = M + \sum_i s_i S_{\text{eff}}(a_i)$! At $q = 0$ ($D = 1$), $S_{\text{eff}}(a_i) = \Pr(T_1 \ge a_i)$; at $q = 1$ (full traversal), $S_{\text{eff}}(a_i) = 1$ for all $i$ and $\mathbb{E}[\text{bytes}] = M + \sum_i s_i$.

### 2.3 Validation on Edge Cases and Canonical Regimes

Verified mechanically in [`verify.test.mjs`](./verify.test.mjs) against exact pagination simulation (`simulatePagination`) and brute-force enumeration over all $2^{12} = 4096$ binary match realizations:

1. **Empty list ($N = 0$)**: $T = 0$, zero posting blocks, $\mathbb{E}[\text{bytes}] = M$, $\mathbb{E}[\text{requests}] = R_0$.
2. **Short list ($1 \le N \le K$)**: Since $|V(q)| \le N < K + 1$, $T = N$ always; every block has $\Pr(T \ge a_i) = 1$, so any split strictly adds $(m - 1)F$ bytes and $m - 1$ requests. **Corollary**: Lists with $N \le K$ (and indeed any list whose entire size fits in one target read) should never be split for first-page bytes.
3. **Sparse list (low selectivity, $|V(q)| \le K$)**: Even when $N \gg K$, if matches are too rare to fill a page + cursor, $T = N$ and every block contributes ($S_{\text{eff}}(a_i) = 1$). Splitting strictly worsens full-scan bytes by $(m-1)F$.
4. **Clustered list**:
   - *Front-clustered* (first $K+1$ matches appear early, $T \ll N$): $\Pr(T \ge a_i)$ drops sharply to $0$ after $T$, strongly favoring small initial blocks.
   - *Back-clustered* (matches appear near $N$, $T \approx N$): $\Pr(T \ge a_i) = 1$ across almost the entire list, favoring large/unbatched blocks.
5. **Exactness under stochastic verification**: Under i.i.d. $\text{Bernoulli}(p)$ matches, $T$ follows a right-censored negative binomial distribution with parameters $(r = K+1, p)$ truncated at $N$:
   $$\Pr(T = t) = \binom{t-1}{r-1} p^r (1-p)^{t-r} \quad (r \le t < N), \qquad \Pr(T = N) = 1 - \sum_{t=r}^{N-1} \Pr(T = t).$$
   In `verify.test.mjs` ($N = 12, K = 3, p = 0.35$, blocks `[3, 4, 5]`), Proposition 1 matches exact enumeration over all $2^{12}$ realizations to $< 10^{-9}$ on both bytes and requests.

### 2.4 Continuous Relaxation for Uniform Batch Size $B$ — and Its Failure Mode

For uniform blocks of size $B$ under affine size $s(b) = F + cb$ and effective per-round latency penalty $\lambda_{\text{req}} = \text{RTT} \cdot \text{BW}$ (converting sequential round trips to equivalent bytes; $\lambda_{\text{req}} = 0$ for pure bytes), let $\tilde{F} = F + \lambda_{\text{req}}$. The number of blocks fetched is $k(T) = \lceil T / B \rceil$.

In the **multi-block regime** ($B \ll T$), approximating $\lceil T / B \rceil \approx T/B + \frac{1}{2}$ gives:
$$\mathbb{E}[\text{cost}(B)] \approx M + \left(\frac{\mathbb{E}[T]}{B} + \frac{1}{2}\right)(\tilde{F} + c B) = M + c\,\mathbb{E}[T] + \frac{\tilde{F}}{2} + \frac{\tilde{F}\,\mathbb{E}[T]}{B} + \frac{c B}{2}.$$
Differentiating with respect to $B$ yields the square-root law:
$$B^*_{\text{cont}} = \sqrt{\frac{2\,\tilde{F}\,\mathbb{E}[T]}{c}} \qquad \left(\text{or } \sqrt{\frac{\tilde{F}\,\mathbb{E}[T]}{c}} \text{ using worst-case overshoot } +1\right).$$

**Critical limit of the continuous relaxation** (verified in `analyze.mjs`, Section 4):
When $\tilde{F}$ is large (high RTT) and $T$ is small and tightly concentrated (e.g., $N = 4000, K = 20, p = 0.5 \implies \mathbb{E}[T] = 42$, Edge 40 ms / 20 Mbps $\implies \lambda_{\text{req}} = 100\text{ KiB}$):
- The continuous formula predicts $B^*_{\text{cont}} \approx 328$ rows.
- The **true discrete optimum** is $B^* = 64$ rows!
- **Why**: At $B = 64$, $\Pr(T \le 64) \approx 0.999$, so the query ALREADY finishes in **1 single round**. Increasing $B$ above $64$ saves zero rounds while paying $c(B - 64)$ wasted bytes. In the **single-block regime**, the discrete optimum clamps near the upper quantile $Q_{1-\alpha}(T)$ of $T$ rather than growing as $\sqrt{\text{RTT}\cdot\text{BW}}$.

---

## 3. Sufficiency Counterexamples and Distribution-Free Bounds

### 3.1 Frequency and Average Selectivity Do Not Suffice

**Theorem 1 (Non-Sufficiency of $(N, \bar{p})$).** Holding term frequency $N$ and average query selectivity $\bar{p} = |V(q)| / N$ strictly constant, shifting where matches occur in the list order can reverse the ranking of every fixed batch size $B$ and change the optimal cost by an unbounded factor $\Omega(N / K)$.

**Explicit verified counterexample** (`analyze.mjs`, Section 1): Set $N = 1024$, $|V(q)| = 128$ ($\bar{p} = 0.125$ identically), $K = 20$ (with cursor $\Rightarrow 21$st match), $F = 2400\text{ B}$, $c = 40\text{ B/row}$:

| Match placement (all have $N = 1024, \bar{p} = 0.125$) | $T$ | $B=32$ | $B=64$ | $B=128$ | $B=256$ | $B=512$ | $B=1024$ | `geom(60, 2)` | Best fixed $B$ |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Front-clustered** (`1..128`) | 21 | **3,680 B** | 4,960 B | 7,520 B | 12,640 B | 22,880 B | 43,360 B | 4,800 B | **32** |
| **Periodic / uniform** (`8, 16, ..., 1024`) | 168 | 22,080 B | 14,880 B | 15,040 B | **12,640 B** | 22,880 B | 43,360 B | **12,000 B** | **256** |
| **Back-clustered** (`897..1024`) | 917 | 106,720 B | 74,400 B | 60,160 B | 50,560 B | 45,760 B | **43,360 B** | 52,960 B | **1024** |

- Applying the front-optimal size ($B = 32$) to the back-clustered list costs **2.46×** the optimum (106,720 vs 43,360 B).
- Applying the back-optimal size ($B = 1024$) to the front-clustered list costs **11.78×** the optimum (43,360 vs 3,680 B).
- **Real-world mechanism in SDB**: When `order` sorts by date, category, language, or ID (e.g., museum accession number or book ID), matches for a substring (such as a specific artist, era, or compound phrase) are naturally clustered in one range of the index order rather than uniformly dispersed. Thus, any heuristic using only $(N, \bar{p})$ without positional stopping statistics cannot be optimal across differently ordered lists.

### 3.2 Distribution-Free Minimax Bounds (Unknown Stopping Distribution & Query Frequencies)

Suppose we do not know query frequencies $w_t$ across terms or the stopping distribution $T \in \{1, \dots, N\}$ (including unknown continuation probability $q \in [0, 1]$). Compare any partition $\mathcal{P}$ against an omniscient hindsight oracle $\text{OPT}(T) = F + c T$ that places $[1, T]$ in a single tailored file.

#### Result A — Unconstrained File Count: Overhead-Matched Uniform Batching Is 2-Competitive on Bytes

**Theorem 2 (2-Competitiveness of $B^* = F/c$).** Under affine block cost $s(b) = F + cb$ and cold-cache sequential reads with **unconstrained file count**, the single uniform batch size $B^* = F / c$ (matching payload bytes to fixed overhead: $c B^* = F$) achieves a strict worst-case competitive ratio $< 2$ against the hindsight oracle simultaneously for **every** $T \in \{1, \dots, N\}$ and **every** distribution over $T$ (and every continuation probability $q \in [0, 1]$):
$$\forall T \in \{1, \dots, N\}, \qquad \frac{\text{Cost}(B^*; T)}{\text{OPT}(T)} \le \frac{\lceil T / B^* \rceil (F + c B^*)}{F + cT} < \frac{\left(\frac{T}{F/c} + 1\right) 2F}{F + cT} = 2.$$
Moreover, no single uniform $B$ can achieve worst-case ratio strictly below $2 - O(c/F)$ as $N \to \infty$ (balancing $T = 1$, ratio $\approx 1 + cB/F$, against $T = N$, ratio $\approx 1 + F/(cB)$ gives equality uniquely at $B = F/c$ with ratio $2$).

**Why this directly answers the core research question**:
- When (1) file count is unconstrained, (2) rows have similar marginal byte cost $c$ across tokens (which holds in SDB because all tokens in one index share the same projected table schema!), (3) compression is approximately affine $F + cb$, and (4) the objective is pure transferred bytes (or bytes + fixed per-block cost $\tilde{F}$), **a single index-wide batch size $B^* = \lfloor F / c \rfloor$ is minimax-optimal among all uniform rules and within $2\times$ of an omniscient per-query oracle—even without knowing query frequencies $w_t$ or stopping positions $T$!**
- Notice why SDB's current `postingRows: "auto"` misses this: `auto` sets $B \approx \text{targetBytes} / (10 \cdot \text{bytesPerRow})$, which anchors $B$ to the arbitrary read ceiling (64 KiB / 10 = 6.4 KiB) rather than to the actual measured fixed container overhead $F$! If $F \approx 1.5\text{–}2.5\text{ KiB}$, `auto` over-batches by $2.5\times\text{–}4\times$ on short-row tables like Aozora.

#### Result B — Where Uniform Batching Breaks Down: File Budgets and Sequential Rounds

Theorem 2 requires $m = \lceil N / (F/c) \rceil$ files per term and $\lceil T / (F/c) \rceil$ sequential rounds! Under a **file-count budget** $m_{\max} \ll N / (F/c)$ (such as Cloudflare Workers Assets `maxFiles = 95,000` shared across all frequent terms) OR under sequential-round latency constraints:
- Uniform batching with at most $m$ files is forced to $B = \lceil N / m \rceil$. At $T = 1$, its competitive ratio explodes linearly in $N / m$:
  $$\frac{\text{Cost}(\text{uniform } m; T = 1)}{\text{OPT}(1)} = \frac{F + c \lceil N / m \rceil}{F + c} = \Theta\!\left(\frac{N}{m \cdot (F / c)}\right).$$
- **Theorem 3 (Constant-Competitive Geometric Variable Boundaries in $O(\log N)$ Files).** Partitioning a list into geometrically growing blocks $b_0 = \lceil F/c \rceil$, $b_k = \lceil b_0 r^k \rceil$ ($r > 1$, truncated at $N$) uses only
  $$m_{\text{geom}} = \left\lceil \log_r\!\left(1 + \frac{N(r-1)}{b_0}\right) \right\rceil = O(\log N)$$
  files and at most $m_{\text{geom}} = O(\log N)$ sequential rounds, while achieving a **constant competitive ratio** for every $T \in \{1, \dots, N\}$ simultaneously! Specifically, for $r = 2$ and $b_0 = F/c$:
  - If $T$ falls in block $k \ge 1$ ($a_k = b_0(2^k - 1) + 1 \le T$), the cumulative rows read are $b_0(2^{k+1} - 1) < 2 T + b_0$, and the fixed overhead paid is $(k+1)F \le F \log_2(2T/b_0 + 2)$.
  - For $F = 2400\text{ B}, c = 40\text{ B/row}$ ($b_0 = 60$), the exact verified worst-case ratio across all $N \le 262{,}144$ is **2.490** using at most **13 files**!

**Verified comparison** (`analyze.mjs`, Section 2; $F = 2400\text{ B}, c = 40\text{ B/row}$):

| List length $N$ | Unconstrained uniform $B^*$ (ratio, files) | Geometric `geom(60, 2)` (ratio, files) | Uniform at **same file budget** as geometric ($B$, ratio) |
|---:|---|---|---|
| 256 | $B=64$ (2.033, 4 files) | **2.479**, 3 files | $B=86$ (2.393) |
| 1,024 | $B=64$ (2.033, 16 files) | **2.490**, 5 files | $B=205$ (4.344) |
| 4,096 | $B=64$ (2.033, 64 files) | **2.490**, 7 files | $B=586$ (10.590) |
| 16,384 | $B=64$ (2.033, 256 files) | **2.490**, 9 files | $B=1,821$ (30.836) |
| 65,536 | $B=64$ (2.033, 1,024 files) | **2.490**, 11 files | $B=5,958$ (98.656) |
| 262,144 | $B=64$ (2.033, 4,096 files) | **2.490**, 13 files | $B=20,165$ (**331.557**) |

#### Result C — Critical Caveat: Double-Exponential Compounding with Speculative Doubling

In `analyze.mjs` (Section 6, $N = 4096, p = 0.25, K = 20$):
- When `geom(60, 2)` is paired with SDB's **existing exponential speculative read-ahead** (`width = 1, 2, 4, ...`), missing block 0 (`[1..60]`) causes wave 2 to fetch **both** block 1 (`120` rows) AND block 2 (`240` rows) simultaneously—transferring 420 rows (**24,000 B**) when sequential geometric reads only needed 180 rows (**12,000 B**)!
- **Structural insight**: Geometric block sizing and exponential speculative read-ahead (`1, 2, 4, ...`) are **dual mechanisms** achieving $O(\log(T/b_0))$ rounds. Running both simultaneously compounds into super-exponential over-read. If geometric block boundaries are ever adopted, speculative width on those lists must be capped (`width = 1` for paginated calls; parallel only for unlimited scans), whereas uniform blocks rely on SDB's speculative doubling to keep rounds logarithmic at the cost of $O(N/B)$ files.

#### Result D — Unknown Query Weights $w_t$ Across Heterogeneous Terms

When query weights $w_t$ over vocabulary $t \in \mathcal{V}$ are unknown, an adversary puts weight $1$ on whichever single term $t$ has the worst ratio $\text{Cost}_t / \text{OPT}_t$.
- Therefore, minimax competitive ratio across terms equals $\max_{t \in \mathcal{V}} \text{ratio}_t$.
- A single global $B$ suffers if:
  1. Per-term row widths $c_t$ vary significantly across tokens (e.g., long-document tokens vs short-title tokens), inflating the worst-case ratio by $\max_t (c_t / \bar{c}, \bar{c} / c_t)$; or
  2. The global file budget $F_{\max}$ forces $B \gg F/c$ to fit the heaviest Zipfian head terms, penalizing medium-frequency terms unnecessarily; or
  3. Some terms are dominated by full scans ($T \approx N$) while others are dominated by early hits ($T \ll N$).

---

## 4. System Extensions, Physical Accounting, and Breakdown of Additivity

Real SDB execution (`src/plugins/engine/parquet/contains.ts`, `inverted.ts`, `planner/write.ts`, `planner/table-transport.ts`) departs from the single-list sequential baseline in five concrete ways.

### 4.1 Shared Hash-Bucket Files

In `planner/write.ts` (lines 616–635), only frequent terms (`df > B`) whose chunk count fits in the remaining file slots receive dedicated consecutive files (`first_file`). All other terms (`df <= B`, or frequent terms that overflow the file budget) fall back to $H$ shared hash buckets (`0 .. H-1`), where each chunk key `chunk:term` is hashed independently to $h(\text{chunk}:\text{term}) \in \{0, \dots, H-1\}$.

- **Collision inflation**: Reading chunk $i$ of a non-dedicated term fetches the entire bucket file $h(i:t)$, whose size is
  $$s^{\text{shared}}(h) = F + c \sum_{(j, u):\, h(j:u) = h} b_{j,u},$$
  pulling unrelated colliding tokens along with $B_i$.
- **Self-collision coupling**: Two chunks $i \ne j$ of the *same* term $t$ can hash to the same bucket $h(i:t) = h(j:t)$ with probability $1/H$. Because `stream` in `table-transport.ts` does **not** cache posting files in JS memory (only deduplicating *concurrent* in-flight fetches via `active`), sequential reads of colliding chunks in different rounds pay the transfer twice (unless browser HTTP cache hits), whereas parallel reads in the *same* speculative wave deduplicate via `active` into **one** physical transfer!

### 4.2 Filter Pruning (`postings.filters`)

When `filterBy` is configured and `chunks > 1`, `contains.ts` calls `matchingChunks(term, values)` via `read` (cached in client memory), reading the filter directory hash bucket(s) for `term:value` to obtain the sorted subset $S_{\text{sel}} \subseteq \{0, \dots, m-1\}$ of chunks containing at least one row with a requested filter value.
- Let $M_{\text{filt}}$ be the bytes of the filter directory lookup (paid once per `(term, value)` bucket per client).
- Let $T_{\text{filt}}$ be the stopping position measured over the **filtered** candidate stream.
- Block $B_i$ is read iff $i \in S_{\text{sel}}$ **and** $T_{\text{filt}} \ge a_i$.
- **Two opposing effects of block size $B$**:
  1. Smaller $B$ increases chunk-level pruning selectivity: if category $v$ occurs with density $\rho_v$ independently across rows, the probability a chunk of size $B$ is non-empty for $v$ is $1 - (1 - \rho_v)^B$, so wasted non-matching rows in fetched chunks shrink as $B$ decreases.
  2. Smaller $B$ grows `postings.filters` linearly in $\min(m, \text{matches}_v)$ chunk IDs per `(term, category)` entry, increasing directory size and potentially pushing `postings.filters` into more hash buckets.
  3. **Trade-off with geometric blocks**: Large tail blocks in a geometric partition lose filter-pruning granularity (a 1,920-row tail block almost certainly contains every common category $v$, making $1 - (1-\rho_v)^{1920} \approx 1$).

### 4.3 Multi-Token Verification and Candidate Selection

- **Current SDB**: `candidates(text)` looks up all distinct n-grams $g_1, \dots, g_d$ of `spell(text)` in the paged `dictionary` table (`read`, cached). This can touch up to $d$ dictionary hash buckets (in parallel, 1 round). If any n-gram is absent, 0 posting reads occur. Otherwise, SDB reads **only the single rarest n-gram** $g^* = \arg\min_g \text{df}(g)$.
- **Why multi-token intersection is coupled**: If a query like `"starry night"` has two moderately common bigrams (`st` and `ni`) whose intersection is tiny ($|V(q)| = 4$), single-token scanning must scan the entire list of $g^*$ ($T = N$). Intersecting two posting lists (e.g., via docID-only bitmaps/postings before fetching full payloads, as in `containsSelect()`) changes the selectivity $p$ and stopping position $T$, but incurs extra round trips and/or secondary table fetches and requires docID alignment across lists—breaking per-list independence.

### 4.4 Speculative Exponential Read-Ahead (SDB's `width = 1, 2, 4, 8, 16, 32`)

In `src/plugins/engine/parquet/contains.ts` (lines 99–133):
- Unlimited `search()` starts at `width = 32`.
- Paginated `page()` or finite `limit` starts each call at `width = 1`, drains buffered rows from `state.buffer[state.offset..]`, and whenever more candidates are needed, fetches `count = min(width, remaining)` consecutive blocks via `Promise.all` and doubles `width = min(width * 2, 32)`.

For a single first-page fetch over blocks $B_0, \dots, B_{m-1}$, partition blocks into **waves** $W_1 = \{0\}$, $W_2 = \{1, 2\}$, $W_3 = \{3, 4, 5, 6\}$, $W_4 = \{7, \dots, 14\}$, $W_5 = \{15, \dots, 30\}$, $W_6 = \{31, \dots, 62\}$, and width-32 waves thereafter. Let $\text{first}(r)$ be the first block index of wave $r$. Then wave $r$ is launched **in full** if and only if $T \ge a_{\text{first}(r)}$:
$$\mathbb{E}[\text{bytes}_{\text{spec}}] = M + \sum_{r} \Pr(T \ge a_{\text{first}(r)}) \sum_{j \in W_r} s_j, \qquad \mathbb{E}[\text{rounds}_{\text{spec}}] = R_0 + \sum_{r} \Pr(T \ge a_{\text{first}(r)}).$$
- **Cross-page amortization**: Any unconsumed rows fetched in the final wave of Page 1 remain in `state.buffer` inside the cursor `WeakMap` and serve Page 2+ at **0 extra bytes and 0 rounds** (as observed in PR #130 for `th` at `limit = 513`: Page 1 read +48.3% more bytes, Page 2 read 0 B, full traversal was unchanged).
- **Non-additivity consequence**: Because every block $j \in W_r$ inherits the trigger probability $\Pr(T \ge a_{\text{first}(r)}) \ge \Pr(T \ge a_j)$ of its wave's *first* block, the marginal cost of block $B_j$ depends on its **block index $j$** (which determines its wave $r$), **not** just on its interval $[a_j, e_j]$!

### 4.5 Cache Reuse

Three distinct cache layers exist in SDB deployments:
1. **Client JS `Map` cache (`read` in `table-transport.ts`)**: Permanently caches `manifest.json`, `dictionary` shards, and `postings.filters` shards for the lifetime of a `createClient()` instance. A second query sharing n-grams or dictionary hash buckets pays 0 bytes for those shards.
2. **In-flight deduplication (`active` in `table-transport.ts`)**: Deduplicates concurrent requests to the exact same file path on `stream` (including concurrent queries or same-wave hash collisions).
3. **Browser / CDN HTTP cache**: Posting files are immutable content-versioned paths under `<version>/...`, so repeat visits to the same posting file across separate queries (or Back/Next navigation without cursor reuse) hit HTTP cache.

### 4.6 Physical Transfer Accounting Framework

To prevent conflating incomparable quantities across local vs HTTP experiments, every model and experiment must account for **five distinct physical resources**:

1. **Physical Transfers ($N_{\text{req}}$)**: Count of distinct file fetches issued to the transport layer (`io.files` calls after `read` cache and `active` deduplication; note whether HTTP cache is cold or warm).
2. **Sequential Request Rounds ($N_{\text{round}}$)**: Number of critical-path network round trips:
   - Cold startup: 1 round for `manifest.json` (plus preloaded directory pages if any).
   - Dictionary lookup: 1 round (up to $|\text{tokens}(q)|$ parallel dictionary shard fetches; subject to browser connection cap $C_{\text{conn}}$, e.g., 6 on HTTP/1.1, adding $\lceil k / C_{\text{conn}} \rceil$ serialized batches if unmultiplexed).
   - Filter directory lookup (when `where` and `chunks > 1`): 1 additional sequential round.
   - Posting waves: 1 round per speculative wave $r$ (or $\lceil |W_r| / C_{\text{conn}} \rceil$ effective rounds when wave width exceeds concurrent stream capacity).
   - **Latency model**:
     $$\text{Time} \approx \sum_{\text{round } r} \left(\text{RTT} + \frac{\sum_{j \in W_r} (s_j + H_{\text{HTTP}})}{\text{BW}} + t_{\text{decode}}(W_r)\right),$$
     where $H_{\text{HTTP}}$ is HTTP request/response header framing (excluded in local payload measurements, explicitly included in HTTP experiments).
3. **Transferred Bytes ($B_{\text{wire}}$ vs $B_{\text{payload}}$)**: Separate raw file payload bytes (local measurements) from HTTP wire bytes (response bodies + headers + TLS/framing, measured via localhost HTTP / Resource Timing).
4. **Client Decoding Cost ($t_{\text{decode}}$)**: Per fetched file, `hyparquet` parses the Thrift footer, decompresses column pages via `fzstd`, converts logical types, and `inverted.ts` sorts rows by `sdb_rank` ($O(b_i \log b_i)$). Smaller blocks increase the number of Parquet footers parsed and Zstd contexts initialized.
5. **Peak Client Memory ($M_{\text{peak}}$)**: Bounded by the largest simultaneous in-flight wave (compressed `ArrayBuffer`s + decompressed JS row objects) plus cursor `state.buffer` retained across pages:
   $$M_{\text{peak}} \approx \max_{\text{wave } r} \sum_{j \in W_r} \bigl(s_j + \alpha_{\text{js}} \cdot u(B_j)\bigr),$$
   where $u(B_j)$ is uncompressed payload size and $\alpha_{\text{js}} \ge 2$ reflects JS object/string expansion. Note that SDB's `width = 32` wave at large `B = 2048` materializes up to $65{,}536$ full JS row objects simultaneously in memory!

### 4.7 Summary: Where Additive Block Costs Hold vs Cease to Apply

| Feature / Mechanism | Additive per-block cost $\sum_i c(a_i, e_i)$? | Why / Exact Mathematical Impact |
|---|---|---|
| Dedicated files, cold cache, sequential reads, fixed affine/empirical $s(a_i, e_i)$ | **YES** | $\sum_i (s(a_i, e_i) + \lambda) \Pr(T \ge a_i)$ depends only on $(a_i, e_i)$. |
| Multi-page sequential reads with continuation distribution $p_r$ | **YES** | Replaces $\Pr(T \ge a_i)$ with $S_{\text{eff}}(a_i) = \Pr(T_D \ge a_i)$. |
| Non-linear Zstd / Parquet V2 compression within each independent file | **YES** (at block level, NOT element level) | Still additive *across* files because each file compresses independently; fails Pibiri-Venturini point-wise $O(n)$ property, requires $s(a_i, e_i)$ estimation or measurement. |
| Filter pruning with independent `.filters` cost fixed | **YES** (conditional on $S_{\text{sel}}$) — **NO** when `.filters` directory size/buckets vary with partition | Changing partition changes `.filters` entry sizes and hash-bucket count globally. |
| **Speculative exponential doubling (`1, 2, 4, ..., 32`)** | **NO** (1D block-additive breaks) | Block $j$'s survival weight is $\Pr(T \ge a_{\text{first}(w(j))})$, which depends on block index $j$; requires 2D wave-indexed DP. |
| **Shared hash-bucket files** | **NO** | File size couples all colliding chunks across terms; same-term collisions couple distinct blocks in the same list. |
| **Warm cache / multi-query session reuse** | **NO** | Second access to a cached file costs $0$; cost is submodular over the union of accessed files across queries. |
| **Browser HTTP/1.1 connection cap ($C_{\text{conn}} = 6$)** | **NO** | Parallel wave latency depends on $\lceil |W_r| / C_{\text{conn}} \rceil$ and straggler max across concurrent fetches. |
| **Global file budget ($\sum_t m_t \le F_{\max}$)** | **Coupled across lists** | Separable via Lagrangian multiplier $\lambda$, exact on convex frontiers, non-convex duality gap possible at shared/dedicated transitions. |

---

## 5. Small-Instance Exact Oracle, Dynamic Programming, and Global File Budget Coupling

### 5.1 Enumerative Oracle vs 1D Additive Dynamic Programming

For a list of length $N$, there are $2^{N-1}$ legal contiguous partitions (each of the $N-1$ interior gaps is either a cut or not).
- **Small-instance oracle** (`enumerateOptimalPartition` in [`model.mjs`](./model.mjs)): Exhaustively evaluates all $2^{N-1}$ legal cuts (feasible for $N \le 20$) under **any** cost functional—additive, concave, non-uniform row sizes, speculative doubling waves, or block-count caps.
- **Exact 1D DP for additive block costs** (`dpOptimalAdditive`): When total cost is $\sum_{i=1}^m c(a_i, e_i)$ (e.g., $c(a, e) = (s(a, e) + \lambda) S_{\text{eff}}(a)$), the optimal cost to partition $\{1, \dots, e\}$ satisfies:
  $$\text{DP}[0] = 0, \qquad \text{DP}[e] = \min_{1 \le a \le e} \bigl(\text{DP}[a-1] + c(a, e)\bigr)$$
  in $O(N^2)$ time and $O(N)$ space (and $O(N^2 M)$ to trace the exact optimal frontier $C^*(m)$ for every file count $m = 1, \dots, M$).
- **Verification** (`verify.test.mjs`): Across affine, concave Zstd-like ($s = F + c b^{0.8}$), and non-uniform row-width instances ($N \in [13, 15]$), both unconstrained and constrained to $m \le 5$ blocks, `dpOptimalAdditive` matches `enumerateOptimalPartition` to $< 10^{-9}$.

### 5.2 Counterexample: 1D Additive DP Fails Under Speculative Doubling — Wave-Indexed DP Recovers Exactness

Consider $N = 12$, $F = 100\text{ B}$, $c = 200\text{ B/row}$, and stopping distribution $\Pr(T = 2) = 0.45$, $\Pr(T = 4) = 0.45$, $\Pr(T = 12) = 0.10$ (`analyze.mjs`, Section 3; verified in `verify.test.mjs`):

| Solver / Policy | Partition (block sizes) | Expected Bytes (Sequential) | Expected Bytes (SDB Speculative `1, 2, 4, ...`) |
|---|---|---:|---:|
| Exact Oracle (Sequential) / 1D Additive DP | `[2, 2, 8]` | **945 B** | 1,710 B (+71.0% over speculative optimum!) |
| **Exact Oracle (Speculative) / 2D Wave DP** | **`[2, 1, 1, 8]`** | 1,000 B | **1,000 B** |

- **Why 1D additive DP fails**: `[2, 2, 8]` places block 2 (`[3..4]`) and block 3 (`[5..12]`) into wave 2 (`width = 2`). Whenever $T > 2$ (probability $0.55$), SDB's doubling reader fetches **both** `[3..4]` and the giant tail `[5..12]` together, wasting $0.45 \times (100 + 8 \times 200) = 765\text{ B}$!
- **Why the speculative optimum `[2, 1, 1, 8]` wins**: It intentionally splits `[3..4]` into two 1-row blocks so wave 2 fetches `[3]` and `[4]` (`width = 2`) and pushes the 8-row tail `[5..12]` into wave 3 (triggered with probability only $0.10$ instead of $0.55$)!
- **Wave-indexed DP** (`dpOptimalSpeculative` in [`model.mjs`](./model.mjs)): Because all blocks within wave $r$ share the single trigger probability $\Pr(T \ge a_{\text{first}(r)})$, tracking the wave index $r$ restores additivity across waves and matches the exact enumerative oracle to $< 10^{-9}$!

### 5.3 Global File-Budget Coupling Across Lists

Suppose an index contains $V$ terms $t = 1, \dots, V$ with query weights $w_t \ge 0$, and the host imposes a global file budget $F_{\max}$ (e.g., `maxFiles - reservedFiles - otherTables`). Each term $t$ chooses a feasible layout option $(m_t, C_t)$ consuming $m_t$ dedicated files (or $m_t = 0$ dedicated files if placed in shared hash buckets) at weighted expected query cost $w_t C_t(m_t)$:
$$\min_{\{m_t\}} \sum_{t=1}^{V} w_t C_t(m_t) \qquad \text{subject to} \qquad \sum_{t=1}^{V} m_t \le F_{\max}.$$

This is a **Multiple-Choice Knapsack Problem (MCKP)** / separable discrete resource allocation problem:

1. **Lagrangian Decoupling**: Introducing a single shadow price $\lambda \ge 0$ per file yields the dual objective
   $$g(\lambda) = -\lambda F_{\max} + \sum_{t=1}^{V} \min_{m_t} \bigl(w_t C_t(m_t) + \lambda m_t\bigr),$$
   which **completely decouples** across terms! Each term $t$ independently minimizes its cost with an added per-block file penalty $\lambda / w_t$.
2. **Exactness on Convex Frontiers**: If each term's Pareto frontier $m \mapsto C_t^*(m)$ is discrete convex (diminishing marginal byte savings per additional file, which holds for affine/concave sequential single-list partitioning over unrestricted cuts), then greedy marginal allocation (repeatedly giving one extra file to the term with largest $-\Delta (w_t C_t^*) / \Delta m_t$) solves the global problem **exactly** in $O(F_{\max} \log V)$ time with zero duality gap (`verify.test.mjs`, test 5.1).
3. **Strict Duality Gap Under Non-Convexity**: In real SDB builds, $C_t^*(m)$ can be **non-convex** for two structural reasons:
   - Restricting batch sizes to powers of two ($B \in \{32, 64, \dots\}$) creates discrete jumps in $m_t = \lceil N_t / B \rceil$;
   - The **shared-bucket vs dedicated-file transition** (`planner/write.ts` lines 625–629): a term either takes $0$ dedicated files (paying shared-bucket collision cost) or jumps abruptly to $\lceil N_t / B \rceil$ dedicated files at once!
   Under non-convex frontiers, the problem is weakly NP-hard (reducible from 0-1 Knapsack), exact global optimization requires pseudo-polynomial DP (`solveGlobalBudgetDP`, $O(V \cdot F_{\max} \cdot M_{\max})$), and pure Lagrangian relaxation exhibits a strict duality gap.
   **Verified example** (`analyze.mjs`, Section 5): Two identical lists with options `{(1 file, cost 100), (2 files, cost 85), (4 files, cost 10)}`:
   - At budget $F_{\max} = 4$: exact global DP chooses `(2, 2)` with cost **170**, while the Lagrangian dual bound is **140** (strict duality gap of **30**).
   - At budget $F_{\max} = 5$: exact global DP breaks symmetry and chooses `(1, 4)` with cost **110**, whereas uncoordinated Lagrangian evaluation at $\lambda = 30$ either picks `(1, 1)` (cost 200) or `(4, 4)` (infeasible, 8 files).

---

## 6. Theoretical Answers to the Research Question (Summary of Hypotheses for Phase 2)

Before touching any held-out dataset, the theoretical model makes **five falsifiable predictions** that directly answer the research question and guide the frozen evaluation plan in [`evaluation-plan.md`](./evaluation-plan.md):

1. **When one index-wide batch size $B$ CAN compete**:
   - Homogeneous row widths $c_t \approx c$ across tokens, sufficient host file budget ($F_{\max}$ does not force $B \gg F/c$), and moderate/balanced stopping workloads.
   - Setting $B \approx F/c$ (estimated via a **two-point sample** separating fixed Parquet/Zstd container overhead $F$ from marginal per-row bytes $c$, rather than dividing a single 256-row sample by `targetBytes / 10`) is provably $< 2$-competitive on sequential bytes for *any* unknown stopping distribution, and predicts a smaller $B$ for short-row tables (explaining why Aozora regressed at $B=256$ in `dced768`).
2. **When one index-wide batch size $B$ CANNOT compete with per-token sizing**:
   - Under tight `maxFiles` budgets (where Zipfian head terms consume the file budget and force global $B$ up for every term, whereas per-token sizing gives smaller $B_t$ to medium terms and larger $B_t$ to extreme head terms or allocates dedicated files by marginal savings);
   - Under strongly heterogeneous token selectivity / continuation workloads (front-clustered vs back-clustered lists, or full-scan vs first-page terms) when workload information is available.
3. **When variable boundaries (geometric blocks) beat BOTH global and per-token uniform sizes**:
   - Under simultaneous uncertainty over stopping depth $T$ (or unknown continuation probability $q \in [0, 1]$) **and** tight file budgets: geometric blocks achieve $< 2.5\times$ worst-case byte ratio in $O(\log N)$ files vs $\Theta(N / m)$ for uniform blocks—**provided** speculative doubling is disabled on geometric lists (`width = 1`) and filter-pruning degradation on large tail blocks is acceptable.
4. **Where latency overturns byte-optimal sizing**:
   - On high-RTT networks (Mobile 4G / 3G), sequential round trips dominate small-payload transfers; optimal $B$ increases toward the upper quantile of $T$ (single-round completion) rather than staying at $F/c$, unless speculative parallelism hides the rounds.
5. **Where any optimality claim is strictly limited**:
   - Without workload information (query frequencies $w_t$, match clustering / stopping CDF $\Pr(T \ge a)$, continuation depth $q$, and network RTT/BW), **no single rule dominates** across all workloads; only minimax/competitive guarantees (Theorem 2 & Theorem 3) hold without workload priors.
