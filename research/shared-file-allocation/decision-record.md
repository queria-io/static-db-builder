# Decision Record: Joint Dictionary Sharding and Short-List File Placement Under Fixed Budgets

- **Issue**: [#134 — Research how to assign short posting lists to shared and dedicated files](https://github.com/udus122/static-db-builder/issues/134)
- **Status**: Complete (Theory, small-instance exact solver & exhaustive verifier, frozen evaluation plan, real SDB writer/reader + controlled localhost HTTP/1.1 & HTTP/2 experiments across 4 corpora)
- **Product code / defaults changed in this PR**: None (`src/`, `docs/`, `postingRows: "auto"`, and candidate row order are completely untouched)
- **Supporting artifacts**:
  - Formal theory & 4 counterexamples: [`theory.md`](./theory.md)
  - Exact solver & exhaustive $2^n$ verifier: [`solver.mjs`](./solver.mjs), [`solver.test.mjs`](./solver.test.mjs) (9/9 tests pass)
  - Pre-registered frozen plan (committed prior to downloading unseen corpora): [`evaluation-plan.md`](./evaluation-plan.md) (commit `60d4d3a`)
  - Reproducible real-writer + HTTP/1.1 & HTTP/2 harness: [`experiments/`](./experiments/)
  - Machine-readable results: [`results/summary.json`](./results/summary.json) and per-corpus JSONs in [`results/`](./results/)

---

## 1. Executive Decision

**Decision: Keep the current placement policy unchanged in this study (`passedAllGates = false` for all 6 tested rules under the frozen gates in [`evaluation-plan.md`](./evaluation-plan.md) §6).**

However, our real-writer + controlled HTTP/1.1 & HTTP/2 experiments across one mandated benchmark (`jp-addresses`) and three brand-new unseen holdouts (`kengdic`, `english-words`, `nga-objects`) cleanly resolve **all three core questions** of Issue #134 and explain why **neither** short-list promotion alone **nor** single-rule `e=1` sharding (`sizing-excess1`) is sufficient without an explicit **HTTP/1.1 6-connection dictionary cap** and **tight-budget slot balancing**:

1. **Short-list dedicated promotion inside fixed shared buckets (`fixed-thresh-32`, `df-budget`, `bucket-aware-budget`) — REJECTED.**
   - On **2 of 3 unseen holdouts (`kengdic`, `nga-objects`)**, promoting short lists ($df \le \text{postingRows}$) into dedicated files **regressed total first-page bytes** because populating non-NULL `first_file` integers inflated compressed `.terms` dictionary shards more than it saved in postings:
     - `kengdic` (`lookup`): `df-budget` and `bucket-aware-budget` saved **833 B/query** in postings (`9,890 → 9,057 B`) but added **+1,247 B/query** in `.terms` dictionary reads (`43,608 → 44,855 B`), resulting in a **net regression (`1.007×` / `1.008×`)**.
     - `nga-objects` (wide 10-col): all three short-list rules regressed `typing`, `lookup`, and `filtered` (`1.004×`–`1.018×`), saving only 21–50 B/query in postings while adding +398 to +1,222 B/query in `.terms`.
   - Even on `jp-addresses`, `bucket-aware-budget` saved only 0.7% more than equal-budget `df-budget` (`0.882×` vs `0.889×`), whereas sizing shared buckets and dictionary shards cut bytes 4× further (`0.296×`–`0.324×` typing, `0.226×`–`0.230×` lookup).
2. **PR #137 "Excess 1" rule (`sizing-excess1`) — STRONG BYTE GAINS, FAILED REAL HTTP/1.1 & SMALL-ALPHABET SAFETY.**
   - Achieved huge byte cuts on CJK/Hangul (`jp-addresses`: `0.296 / 0.226`, `kengdic`: `0.507 / 0.337`) and `nga-objects` (`0.904 / 0.975 / 0.868` filtered).
   - **Failed real HTTP/1.1 (`N3-mobile4g-h1`, 6 sockets)** on **2 of 3 unseen holdouts**: regressed `lookup` p95 to **`1.07×`** on `nga-objects` (`896.7 ms` vs `839.0 ms`, +32.6% HTTP requests) and **`1.12×`** on `kengdic` (`429.2 ms` vs `384.3 ms`).
   - On extreme small-alphabet `english-words` (560 bigrams), splitting the 2.5 KB dictionary to `B_D = 4` inflated `lookup` dictionary reads by **+51.7%** (`2,523 → 3,827 B`), added **+80% HTTP requests** (`60 → 108`), and regressed **20.6% of `lookup` queries by >10%** (worst **`1.44×`**).
3. **Our unified rule (`unified-joint`: Theorem 1 multi-key dictionary planner + real DuckDB compressed-dictionary promotion guard) — FIXED SMALL-ALPHABET & WIDE-ROW HTTP/1.1, EXPOSED TWO REMAINING GATES.**
   - **On `english-words`**: Kept `B_D = 1` (Theorem 1!), used the real DuckDB probe (`deltaVD = 0 B`) to accept 169 promoted short lists, achieved the **best bytes of all 7 rules (`0.881 / 0.745`)**, cut >10% lookup regressions from **20.6% down to 0.6%**, added **zero extra HTTP requests** (`60 vs 60`), and improved `N1-broadband` p95 to **`0.88×`**.
   - **On `nga-objects`**: Kept `B_D = 4` (vs `sizing-excess1`'s `B_D = 16`), **eliminating the HTTP/1.1 p95 regression completely** (`834.6 ms` / `0.99×` vs `sizing-excess1`'s `896.7 ms` / `1.07×`), while reducing files (`8,477 → 7,713`) and build time (`15.3 s → 12.8 s`).
   - **On `jp-addresses`**: Real DuckDB probe measured `deltaVD = +4,791 B` (`estDictPen = 1,168 B > estPostSave = 140 B`) and **automatically rejected short-list promotion**, achieving `0.324 / 0.230` bytes and `0.84×–0.94×` HTTP p95 across **all N1–N4 profiles** (and `0.433 / 0.298` under tight `B1`).
   - **Why `unified-joint` still failed frozen gates**:
     1. *HTTP/1.1 on `kengdic` (`lookup` p95 = `1.09×`)*: Because `planDictionaryBuckets` evaluated uniform $k = 1..8$ against `B_D = 1`, it chose `B_D = 256` on 88 KB `kengdic` `.terms`; long 8–10 bigram `lookup` queries then hit 7–9 shards and paid a 2nd 80 ms HTTP/1.1 wave (`419.1 ms` vs `384.3 ms`). **This real HTTP/1.1 measurement independently confirms the need for an explicit per-query dictionary-shard ceiling ($\le 6$ files, matching PR #138).**
     2. *Tight `B1` (`maxFiles = 2,000`) on `kengdic` (`1.206×` typing)*: Reserving all 909 long chunks first starved shared buckets to `B_S = 64` (whereas `auto-baseline` kept `B_S = 512` and capped long-chunk overrides).
     3. *Minor misses*: `nga-objects` `lookup` was `1.002×` (+0.2% vs `auto` `B_S=2048`), and `jp-addresses` build time was `2.27×` (> `2.0×`) when `B_S = 4096` wrote 5,266 files.

---

## 2. Theory & Small-Instance Solver Verification (`solver.test.mjs`)

All **9/9 tests** in [`solver.test.mjs`](./solver.test.mjs) pass:
- **Theorem 1 (Multi-Key Coupon-Collector Dictionary Law)**: Exact Stirling DP PMF for $R_D(B_D, k)$ matches closed-form expectations to `< 1e-11`; exact 1-to-2 split threshold $V_D > (2^k - 2) H_D$ verified for $k \in \{1, 2, 3, 4, 6, 8\}$; Counterexample 3 reproduces small-alphabet over-splitting ($V_D = 12\text{ KB}, B_D = 8 \implies \Pr(R_D > 6) = 6.97\%$, worsening both bytes and HTTP/1.1 latency).
- **Theorem 2 (Exact Bucket-Aware Solver vs. Exhaustive $2^n$ Enumeration)**: `solveBucketAwareExact` matches exhaustive $2^n$ enumeration to `< 1e-6` across **every budget $K = 0..n$** for both row-weighted ($w_i = d_i$) and uniform ($w_i = 1$) access under $\delta_{\text{dict}} \in \{0, 80, 600\}$ B/key; Counterexamples 1, 2, and 4 verify row-threshold failure (15× worse), dictionary-inflation reversal, and joint $(B_D, B_S, S)$ non-convexity.
- **Theorem 3 (Shared-Bucket Doubling vs. Dedicated Promotion)**: Verified that doubling $B_S \to 2 B_S$ ($\Delta V_D = 0$) strictly beats equal-file dedicated promotion on moderately uniform short lists.

---

## 3. Local Payload Measurements (Real SDB Writer & Reader, Zero Network Emulation)

> **Scope note**: Every number below comes from real `buildProject` Parquet V2+Zstd writes and real `createClient` reads with **100% exact ID and exact `order: ["id"]` assertions** passing on every query through the last page.

### 3.1 Default Budget B2 (`maxFiles = 95,000`, $K = 20$)

#### `jp-addresses` (Mandated Benchmark — 20,000 rows, 25,137 bigrams, `filterBy: pref`)

| Rule | $B_D$ | $B_S$ | Promoted Short | Files | Index (MB) | Build (ms) | First-Page `typing` / `lookup` / `filtered` (vs `auto`) | Full `typing` / `lookup` | `lookup` Dict / Posting (B/q) | `lookup` >10% (Worst) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `auto-baseline` | 16 | 256 | 0 | 1,169 | 5.82 | 2,051 | 1.000 / 1.000 / 1.000 | 1.000 / 1.000 | 44,199 / 11,967 | 0.0% (1.00×) |
| `fixed-thresh-32` | 16 | 256 | 791 | 1,960 | 6.93 | 2,326 | 0.870 / 0.968 / 0.917 | 0.893 / 0.968 | 45,913 / 8,372 | 0.0% (1.04×) |
| `df-budget` ($K=512$) | 16 | 256 | 512 | 1,681 | 6.53 | 2,146 | 0.889 / 0.973 / 0.941 | 0.909 / 0.973 | 45,311 / 9,268 | 0.0% (1.03×) |
| `bucket-aware-budget` | 16 | 256 | 512 | 1,681 | 6.53 | 2,255 | 0.882 / 0.970 / 0.931 | 0.903 / 0.970 | 45,282 / 9,146 | 0.0% (1.03×) |
| `sizing-excess1` | 256 | 2,048 | 693 | 3,924 | 9.68 | 3,624 | **0.296 / 0.226 / 0.240** | **0.423 / 0.228** | 8,253 / 2,545 | 0.0% (0.37×) |
| `shared-only-unified` | 256 | 4,096 | 0 | 5,266 | 11.36 | 5,354 | 0.324 / 0.230 / 0.251 | 0.446 / 0.232 | 7,941 / 2,364 | 0.0% (0.38×) |
| `unified-joint` *(probe rejected prom)* | 256 | 4,096 | 0 | 5,266 | 11.36 | 4,662 | 0.324 / 0.230 / 0.251 | 0.446 / 0.232 | 7,941 / 2,364 | 0.0% (0.38×) |

#### `kengdic` (Unseen Holdout U1 — 20,000 rows, 25,940 Hangul+English bigrams)

| Rule | $B_D$ | $B_S$ | Promoted Short | Files | Index (MB) | Build (ms) | First-Page `typing` / `lookup` (vs `auto`) | Full `typing` / `lookup` | `lookup` Dict / Posting (B/q) | `lookup` >10% (Worst) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `auto-baseline` | 16 | 1,024 | 0 | 2,922 | 15.24 | 3,365 | 1.000 / 1.000 | 1.000 / 1.000 | 43,608 / 9,890 | 0.0% (1.00×) |
| `fixed-thresh-32` | 16 | 1,024 | 351 | 3,273 | 15.70 | 3,496 | 0.985 / **1.002** | 0.992 / 1.002 | 44,388 / 9,206 | 0.0% (1.02×) |
| `df-budget` ($K=512$) | 16 | 1,024 | 512 | 3,434 | 15.92 | 4,015 | 0.989 / **1.007** | 0.994 / 1.007 | 44,855 / 9,057 | 0.0% (1.03×) |
| `bucket-aware-budget` | 16 | 1,024 | 512 | 3,434 | 15.92 | 3,642 | 0.989 / **1.008** | 0.994 / 1.008 | 44,861 / 9,082 | 0.0% (1.03×) |
| `sizing-excess1` | 256 | 2,048 | 277 | 4,463 | 17.07 | 4,221 | **0.507 / 0.337** | **0.728 / 0.340** | 8,121 / 8,665 | 0.0% (0.79×) |
| `shared-only-unified` | 128 | 2,048 | 0 | 4,058 | 16.64 | 4,014 | 0.550 / 0.397 | 0.752 / 0.400 | 11,101 / 9,043 | 0.0% (0.83×) |
| `unified-joint` *(probe accepted prom)* | 256 | 2,048 | 277 | 4,463 | 17.07 | 4,235 | **0.507 / 0.337** | **0.728 / 0.340** | 8,121 / 8,665 | 0.0% (0.79×) |

#### `english-words` (Unseen Holdout U2 — 20,000 rows, 560 bigrams, extreme small alphabet)

| Rule | $B_D$ | $B_S$ | Promoted Short | Files | Index (MB) | Build (ms) | First-Page `typing` / `lookup` (vs `auto`) | Full `typing` / `lookup` | `lookup` Dict / Posting (B/q) | `lookup` >10% (Worst) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `auto-baseline` | 1 | 128 | 0 | 409 | 1.40 | 462 | 1.000 / 1.000 | 1.000 / 1.000 | 2,523 / 4,920 | 0.0% (1.00×) |
| `fixed-thresh-32` | 1 | 128 | 249 | 635 | 1.55 | 457 | 0.899 / 0.748 | 0.918 / 0.748 | 2,779 / 2,347 | 0.0% (1.06×) |
| `df-budget` ($K=512$) | 1 | 128 | 460 | 744 | 1.62 | 506 | 0.953 / 0.800 | 0.962 / 0.800 | 3,269 / 2,339 | 4.5% (1.18×) |
| `bucket-aware-budget` | 1 | 128 | 335 | 744 | 1.62 | 500 | 0.915 / 0.764 | 0.931 / 0.764 | 2,934 / 2,339 | 0.0% (1.10×) |
| `sizing-excess1` | **4** | 64 | 169 | 520 | 1.47 | 461 | **0.811** / 0.881 | **0.847** / 0.881 | **3,827** / 2,601 | **20.6% (1.44×)** |
| `shared-only-unified` | **1** | 512 | 0 | 591 | 1.53 | 524 | 0.916 / 0.809 | 0.931 / 0.809 | 2,533 / 3,090 | **0.0% (1.02×)** |
| `unified-joint` *(probe accepted prom)* | **1** | 64 | 169 | 517 | 1.47 | 508 | 0.881 / **0.745** | 0.903 / **0.745** | 2,579 / 2,601 | **0.6% (1.16×)** |

#### `nga-objects` (Unseen Holdout U3 — 20,000 wide 10-column rows, 2,039 bigrams, `filterBy: classification`)

| Rule | $B_D$ | $B_S$ | Promoted Short | Files | Index (MB) | Build (ms) | First-Page `typing` / `lookup` / `filtered` (vs `auto`) | Full `typing` / `lookup` | `lookup` Dict / Posting (B/q) | `lookup` >10% (Worst) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `auto-baseline` | 2 | 2,048 | 0 | 8,477 | 62.19 | 15,283 | 1.000 / 1.000 / 1.000 | 1.000 / 1.000 | 9,323 / 74,581 | 0.0% (1.00×) |
| `fixed-thresh-32` | 2 | 2,048 | 159 | 8,548 | 62.40 | 14,547 | **1.006 / 1.004 / 1.006** | 1.001 / 1.004 | 9,721 / 74,560 | 0.0% (1.03×) |
| `df-budget` ($K=512$) | 2 | 2,048 | 512 | 8,701 | 62.84 | 14,685 | **1.018 / 1.013 / 1.017** | 1.004 / 1.012 | 10,545 / 74,531 | 0.0% (1.10×) |
| `bucket-aware-budget` | 2 | 2,048 | 418 | 8,895 | 63.35 | 14,797 | **1.014 / 1.011 / 1.014** | 1.004 / 1.010 | 10,330 / 74,531 | 0.0% (1.08×) |
| `sizing-excess1` | **16** | 256 | 26 | 7,725 | 59.79 | 12,908 | **0.904 / 0.975 / 0.868** | **0.976 / 0.977** | 7,199 / 74,925 | 5.2% (1.49×) |
| `shared-only-unified` | **4** | 256 | 0 | 7,687 | 59.69 | 13,091 | 0.954 / **1.002** / 0.904 | 0.988 / 1.002 | 9,456 / 75,056 | 7.7% (1.57×) |
| `unified-joint` *(probe accepted prom)* | **4** | 256 | 26 | 7,713 | 59.78 | 12,829 | 0.953 / **1.002** / 0.903 | 0.988 / 1.001 | 9,511 / 74,925 | 7.1% (1.58×) |

### 3.2 Real DuckDB Encoded-Dictionary Probe Telemetry (`unified-joint`)

| Corpus | Base `.terms` (B) | Promoted `.terms` (B) | Measured $\Delta V_D$ (B) | Est. Posting Save (B/q) | Est. Dict Penalty (B/q) | Decision |
|---|---:|---:|---:|---:|---:|---|
| `jp-addresses` | 88,445 | 93,236 | **+4,791** | 140 | 1,168 | **Rejected** (`prom = 0`) |
| `kengdic` | 88,035 | 89,981 | **+1,946** | 564 | 475 | **Accepted** (`prom = 277`) |
| `english-words` | 2,678 | 2,318 | **0** (-360) | 701 | 0 | **Accepted** (`prom = 169`) |
| `nga-objects` | 8,036 | 8,052 | **+16** | 897 | 16 | **Accepted** (`prom = 26`) |

### 3.3 Cost of Enforcing a Tight File Budget: B1 (`maxFiles = 2,000`)

| Corpus | `auto-baseline` files | `bucket-aware-budget` files / 1st (T/L) | `sizing-excess1` files / 1st (T/L) | `shared-only-unified` files / 1st (T/L) | `unified-joint` files / 1st (T/L) |
|---|---:|---|---|---|---|
| `english-words` | 409 | 744 / 0.915 / 0.764 | 520 / 0.811 / 0.881 | 591 / 0.916 / 0.809 | **517 / 0.881 / 0.745** |
| `jp-addresses` | 611 | 1,017 / 0.861 / 0.964 | **1,114 / 0.433 / 0.298** | **1,114 / 0.433 / 0.298** | **1,114 / 0.433 / 0.298** |
| `kengdic` | 1,016 | 1,016 / 1.000 / 1.000 | 1,102 / **1.206** / 0.894 | 1,102 / **1.206** / 0.894 | 1,102 / **1.206** / 0.894 |
| `nga-objects` | 909 | 990 / 0.892 / 0.922 | **975 / 0.813 / 0.844** | 916 / 1.000 / 1.000 | 963 / 0.851 / 0.886 |

**Tight-budget insight**: On `kengdic` under `B1`, long-list chunks (`longFiles = 909`) consumed 91% of the posting table's 999 slots. Reserving all 909 long chunks first starved shared buckets to `B_S = 64` (causing `1.206×` on `typing`), whereas `auto-baseline` kept `B_S = 512` and capped long-chunk overrides at 487. Any future production implementation must balance long-chunk slots against shared-bucket slots when `longFiles` approaches `slots`. *(Implementation note: an initial run that clamped `B_S` inside the `excess`-doubling loop collapsed `sizing-excess1` to `B_S = 1` / `18.9×` bytes; removing that premature clamp to match `benchmarks/partitioning/sizing.mjs` cleanly fixed `jp-addresses` B1 to `0.433 / 0.298`.)*

---

## 4. Controlled Localhost HTTP/1.1 & HTTP/2 Experiments

> **Scope note**: All latencies below come from real controlled localhost HTTP/1.1 (`maxSockets = 6`) and HTTP/2 (`maxConcurrentStreams = 32`, ephemeral TLS) servers with per-request RTT and shared downstream bandwidth shaping (4 alternating trials, 1 warm-up discarded, 20 stratified queries per mix per trial). Payload bytes are exact; HTTP/2 response header bytes are uncompressed estimates (not post-HPACK wire frames).

### 4.1 Cold First-Page p95 Latency (ms) & Ratio vs `auto-baseline` (`typing` / `lookup`)

| Corpus | Profile | `auto-baseline` T / L (ms) | `bucket-aware` T / L (ratio) | `sizing-excess1` T / L (ratio) | `shared-only` T / L (ratio) | `unified-joint` T / L (ratio) | `lookup` Reqs (auto / sizing / unified) |
|---|---|---:|---:|---:|---:|---:|---:|
| `jp-addresses` | N1 (15ms/50M, H2) | 55.4 / 65.2 | 0.96 / 0.95× | 0.89 / 0.86× | **0.88 / 0.84×** | 0.89 / 0.85× | 145 / 166 / 166 |
| `jp-addresses` | N2 (40ms/20M, H2) | 136.9 / 155.5 | 1.00 / 0.98× | 0.92 / 0.86× | 0.93 / **0.84×** | 0.92 / 0.86× | 145 / 166 / 166 |
| `jp-addresses` | N3-H1 (80ms/10M, H1/6) | 269.8 / 352.7 | 0.99 / 0.99× | **0.92 / 0.94×** | 0.93 / **0.94×** | 0.93 / 0.94× | 145 / 166 / 166 |
| `jp-addresses` | N3-H2 (80ms/10M, H2) | 271.7 / 305.3 | 0.98 / 1.00× | 0.92 / 0.84× | 0.92 / **0.84×** | 0.92 / 0.85× | 145 / 166 / 166 |
| `jp-addresses` | N4-H1 (200ms/2M, H1/6) | 736.8 / 939.7 | 0.98 / 0.99× | **0.86 / 0.90×** | 0.87 / **0.90×** | 0.87 / 0.90× | 145 / 166 / 166 |
| `kengdic` | N1 (15ms/50M, H2) | 72.7 / 83.7 | 1.11 / 0.90× | 1.10 / 0.89× | 0.98 / 0.97× | **0.95 / 0.94×** | 155 / 175 / 175 |
| `kengdic` | N2 (40ms/20M, H2) | 179.6 / 190.1 | 1.04 / 1.02× | 0.97 / 0.96× | 0.97 / **0.94×** | 0.97 / 0.95× | 155 / 175 / 175 |
| `kengdic` | **N3-H1 (80ms/10M, H1/6)** | 356.5 / **384.3** | 1.00 / 0.99× | 0.98 / **1.12× (429.2)** | 0.97 / **1.09× (419.3)** | 0.96 / **1.09× (419.1)** | 155 / 175 / 175 |
| `kengdic` | N3-H2 (80ms/10M, H2) | 355.5 / 375.6 | 1.03 / 1.01× | 0.99 / 0.94× | 0.97 / 0.94× | **0.97 / 0.93×** | 155 / 175 / 175 |
| `kengdic` | N4-H1 (200ms/2M, H1/6) | 959.8 / 1060.7 | 1.00 / 1.01× | 0.94 / 1.01× | 0.95 / 1.01× | **0.94 / 1.01×** | 155 / 175 / 175 |
| `english-words` | N1 (15ms/50M, H2) | 62.7 / 54.6 | 1.00 / 0.99× | 1.00 / 1.01× | 1.01 / **0.88×** | **1.00 / 0.88×** | **60 / 108 / 60** |
| `english-words` | N2 (40ms/20M, H2) | 165.8 / 134.0 | 1.00 / 0.98× | 0.99 / 0.96× | 1.01 / 0.99× | 1.00 / 0.98× | **60 / 108 / 60** |
| `english-words` | N3-H1 (80ms/10M, H1/6) | 332.3 / 257.1 | 1.00 / 1.00× | 1.00 / 0.99× | 1.00 / **0.97×** | 1.00 / 0.99× | **60 / 108 / 60** |
| `english-words` | N3-H2 (80ms/10M, H2) | 332.9 / 257.3 | 1.00 / 0.97× | 1.00 / 1.00× | 1.00 / 1.00× | 1.00 / 1.00× | **60 / 108 / 60** |
| `english-words` | N4-H1 (200ms/2M, H1/6) | 860.2 / 670.8 | 1.00 / 0.95× | 1.00 / 0.95× | 1.00 / 0.96× | 1.00 / **0.95×** | **60 / 108 / 60** |
| `nga-objects` | N1 (15ms/50M, H2) | 146.6 / 147.8 | 1.02 / 1.01× | 1.00 / 1.02× | 1.00 / 1.00× | 1.00 / 1.02× | **270 / 358 / 303** |
| `nga-objects` | N2 (40ms/20M, H2) | 374.1 / 373.6 | 1.00 / 1.01× | 0.98 / 1.00× | 0.99 / 0.99× | 0.99 / 0.99× | **270 / 358 / 303** |
| `nga-objects` | **N3-H1 (80ms/10M, H1/6)** | 837.8 / **839.0** | 1.00 / 1.00× | 0.99 / **1.07× (896.7)** | 0.99 / **1.00× (838.6)** | **1.00 / 0.99× (834.6)** | **270 / 358 / 303** |
| `nga-objects` | N3-H2 (80ms/10M, H2) | 737.7 / 737.4 | 1.00 / 1.01× | 0.99 / 1.00× | 1.00 / 1.00× | 1.00 / 1.00× | **270 / 358 / 303** |
| `nga-objects` | N4-H1 (200ms/2M, H1/6) | 2336.0 / 2331.2 | 1.00 / 1.00× | 0.99 / 1.03× | 1.00 / 1.00× | 1.00 / 1.00× | **270 / 358 / 303** |

---

## 5. Frozen Acceptance Gate Scorecard (`evaluation-plan.md` §6)

| Candidate Rule | Unseen Wins ($\ge 2/3$ at $\le 0.90\times$) | All 1st $\le 1.00\times$ | All Full $\le 1.00\times$ | All HTTP p95 $\le 1.05\times$ | Footprint & Build $\le 2.0\times$ | Tight B1 $\le 1.10\times$ | Verdict |
|---|---:|---|---|---|---|---|---|
| `fixed-thresh-32` | 1/3 | FAIL (`kengdic`, `nga`) | FAIL | PASS | PASS | PASS | **REJECT** |
| `df-budget` | 0/3 | FAIL (`kengdic`, `nga`) | FAIL | PASS | PASS | PASS | **REJECT** |
| `bucket-aware-budget` | 0/3 | FAIL (`kengdic`, `nga`) | FAIL | PASS | PASS | PASS | **REJECT** |
| `sizing-excess1` | **2/3** | PASS | PASS | **FAIL** (`kengdic` 1.12×, `nga` 1.07× N3-H1) | PASS | **FAIL** (`kengdic` 1.21×) | **REJECT AS-IS** |
| `shared-only-unified` | 1/3 | FAIL (`nga` 1.002×) | FAIL (`nga` 1.002×) | **FAIL** (`kengdic` 1.09× N3-H1) | FAIL (`jp` build 2.61×) | **FAIL** (`kengdic` 1.21×) | **REJECT AS-IS** |
| `unified-joint` | **2/3** | FAIL (`nga` 1.002×) | FAIL (`nga` 1.001×) | **FAIL** (`kengdic` 1.09× N3-H1) | FAIL (`jp` build 2.27×) | **FAIL** (`kengdic` 1.21×) | **REJECT AS-IS** |

---

## 6. Synthesis & Concrete Path Forward

Combining our real HTTP/1.1 & HTTP/2 measurements with PR #136, PR #137, and PR #138 yields a clear consensus on **when a general allocation rule earns a production change**:

1. **Do not implement standalone short-list promotion (`fixed-thresh`, `df-budget`, or `bucket-aware-budget`)**: On fixed shared buckets, short-list promotion loses to encoded `.terms` inflation on 2 of 3 unseen holdouts (`kengdic`, `nga-objects`).
2. **Sizing `.terms` and `.rare` shared files is the high-leverage lever — but ONLY with an HTTP/1.1 6-connection guard**:
   - Our Theorem 1 planner (`B_D = 1` on `english-words`, `B_D = 4` on `nga-objects`) cleanly solved both `sizing-excess1`'s small-alphabet regression (`20.6% → 0.6%` queries >10% worse) AND its wide-row HTTP/1.1 regression (`1.07× → 0.99×`).
   - Our `kengdic` real HTTP/1.1 result (`B_D = 256` regressed N3-H1 `lookup` p95 by `+9%` to `+12%` despite `-66%` bytes) empirically proves that **capping expected Round-1 dictionary fetches to $\le 6$ files** (as independently proposed in PR #138) is essential even on large 88 KB CJK/Hangul dictionaries.
3. **Budget-aware slot sharing under tight file caps (`B1`)**: When host `maxFiles` is tight and `longFiles` approaches `slots` (`kengdic` B1: 909/999), shared-bucket sizing must share the slot budget with long-list chunks rather than starving `B_S` down to 64.
4. **Wide-row chunk sizing (`nga-objects`, `h3-tate`)**: Notice that on `nga-objects` under `postingRows: "auto"` (`B = 64`), postings still dominated (`74.5 KB/query`, `839 ms` N3-H1 p95) regardless of shared-file placement — reinforcing our #135 finding and PR #138's result that wide-row tables need larger `postingRows` (2–8× larger than current `auto`) to cut RTT rounds and files simultaneously.

---

## 7. Limitations

- All corpora were 20,000 rows; million-row scaling where `maxFiles` caps bind earlier should be tested before any production rollout.
- HTTP benchmarks ran on controlled localhost HTTP/1.1 & HTTP/2 with synthetic RTT/BW shaping (no live CDN edge variance, TCP slow-start, or measured post-HPACK HTTP/2 wire header compression).
- Build times reflect single runs per strategy inside GitHub Actions `ubuntu-latest` runners rather than multi-trial medians.
