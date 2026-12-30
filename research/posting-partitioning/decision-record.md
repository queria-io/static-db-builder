# Decision Record: Inverted-List Partitioning for Paginated Search on Static File Hosts

- **Issue**: [#131 — Research optimal inverted-list partitioning for paginated search on static file hosts](https://github.com/udus122/static-db-builder/issues/131)
- **Status**: Phase 1 (Theory & Verification) and Phase 2 (Held-Out Local + HTTP Experiments) complete
- **Product code / defaults changed in this PR**: None (`src/`, `docs/`, and defaults are untouched)
- **Supporting artifacts**:
  - Theory & mathematical analysis: [`theory.md`](./theory.md)
  - Exact oracle / DP / minimax verification suite: [`model.mjs`](./model.mjs), [`verify.test.mjs`](./verify.test.mjs) (13/13 tests pass)
  - Pre-registered frozen evaluation protocol: [`evaluation-plan.md`](./evaluation-plan.md)
  - Reproducible experiment harness: [`experiments/`](./experiments/)
  - Aggregated machine-readable results: [`results/summary.json`](./results/summary.json)

---

## 1. Executive Decision

**Decision: Keep the current `postingRows: "auto"` rule unchanged as SDB's default.**

None of the tested workload-free or workload-adaptive alternatives satisfied the pre-registered acceptance thresholds in [`evaluation-plan.md`](./evaluation-plan.md) Section 6 across the three held-out datasets (`h1-optd`, `h2-jp`, `h3-tate`) and controlled HTTP/1.1 + HTTP/2 profiles (`N1`–`N4`):

1. **Overhead-matched uniform `auto-fc` ($B \approx F/c$) — REJECTED.**
   Although Theorem 2 in [`theory.md`](./theory.md) proves $B^* = F/c$ is strictly $< 2$-competitive on posting bytes when file count is unconstrained, real holdout queries exposed why pure byte-ratio sizing fails in SDB: on `h1-optd` (`auto-fc` chose $B=64$ vs `auto-current` $B=256$), `auto-fc` **regressed** first-page bytes by **+12.4%**, full-scan bytes by **+39.7%**, build time by **2.06×**, and HTTP p95 latency by **+20.8% (N2)** and **+21.3% (N3)**. On `h2-jp`, `auto-fc` saved **6.1%** first-page bytes (below the 15% threshold) while increasing files 3.46×, build time 1.62×, and **regressing HTTP p95 latency by +20.9% (N2) and +24.1% (N3)**. On `h3-tate`, both `auto-current` and `auto-fc` picked $B=64$, missing `fixed-512` (which cut bytes by 22.7% and N2 p95 latency by 46.1%).
2. **Per-token uniform sizing (`per-token-budget`, `per-token-oracle`) and training-DP variable boundaries (`var-dp-train`) — REJECTED.**
   Workload-fitted rules failed to generalize to unseen queries: `per-token-budget` regressed **+20.2%** on `h2-jp` (worst single query **2.80×**), and `per-token-oracle` / `var-dp-train` suffered catastrophic **11.26×** single-query regressions on `h3-tate` (`"tl"`) and up to **5.26×** on filtered queries (`"ter"` where `"attributed to"`), while bloating dictionary metadata by 15–30%.
3. **Workload-free geometric variable boundaries (`var-geom-seq`, $b_k = b_0 \cdot 2^k$, sequential `width = 1`) — PROMISING UNDER TIGHT FILE BUDGETS, REJECTED AS DEFAULT TODAY.**
   Compared apples-to-apples against `proto-auto-fc` (same Parquet V2+Zstd prototype layout), `var-geom-seq` was the strongest alternative: it reduced first-page bytes by **24.1%** (`h1-optd`) and **26.0%** (`h3-tate`), full-scan bytes by **35.7%–37.7%**, and file count by **2.87×–2.97×**, while avoiding shared-bucket collapse under the tight `B1` (`maxFiles = 2,000`) budget. However, it fails to justify a format and reader change today because:
   - Gains on `h2-jp` were negligible (**-0.7%** first-page, **-4.8%** full-scan), failing the $\ge 15\%$ improvement requirement across $\ge 2/3$ holdouts *without* regressions.
   - Large geometric tail blocks caused severe filtered-query regressions on `h3-tate`: **2.94×** on unseen filtered `"vie"` and **3.57×** on filtered `"ter"`, directly confirming [`theory.md`](./theory.md) §4.2.
   - On wide-row `h3-tate`, sequential `width = 1` still trailed `fixed-512` on HTTP p95 latency (**351.0 ms** vs **215.9 ms** on N2; **696.1 ms** vs **426.5 ms** on N3-H1) and increased peak client buffered rows up to **2,048 rows** (5.7× higher than `proto-auto-fc` on `h1-optd`).
   - Combining geometric blocks with SDB's speculative doubling (`var-geom-spec`) strictly worsened first-page and filtered bytes (up to **+20.8%** filtered bytes on `h3-tate`, **1.32×** single-query regression on `h1-optd`), confirming the double-exponential compounding hazard predicted in [`theory.md`](./theory.md) §3.2.
4. **Highest-leverage next direction (for separate engineering work).**
   The holdout data points away from chunk-boundary geometry as the primary bottleneck. On high-cardinality CJK data (`h2-jp`, 18,114 bigrams), dictionary sharding and shared `.rare` hash-bucket co-location accounted for roughly **half of all query bytes**, dwarfing the 0.7%–6.1% differences between batching rules. On wide-row tables (`h3-tate`), `auto-current` under-sized $B$ at 64 instead of 256–512 because fixed-row-count estimation ignores multi-chunk RTT amplification and Zstd sub-linear compression on wide rows. Decoupling **shared-vs-dedicated file placement** from chunk splitting and calibrating wide-row sizing are more promising future PRs than replacing uniform chunking.

---

## 2. Theoretical Summary & Empirical Model Calibration

### 2.1 Theoretical Results Verified (`theory.md`, `verify.test.mjs`)

All 13 assertions in [`verify.test.mjs`](./verify.test.mjs) pass against exact enumerative oracles:

- **Exact Cold-Cache Stopping Model**: Under a stopping rank $T$ (where paginated search requires the $(K+1)$-th match to determine `hasMore`), expected bytes are $E[\text{bytes}] = M + \sum_{i=1}^m s_i \Pr(T \ge a_i)$ sequentially and $M + \sum_{w} S_w \Pr(T \ge \text{start}_w)$ under speculative wave schedules (`width = 1, 2, 4, 8`).
- **Impossibility of Universal $(N, \text{avg selectivity})$ Sizing**: Two datasets with identical $N$, identical $df$, and identical average selectivity (matches clustered in the front vs back of `order`) flip the optimal uniform $B$ from small ($B \approx 64$) to maximal ($B = N$).
- **Minimax Regret (Theorems 2 & 3)**:
  - *Unconstrained file count*: Uniform overhead-matched batching $B^* = F/c$ is strictly **$< 2$-competitive** on bytes across all $T \in [1, N]$. No deterministic rule can beat $2$ asymptotically on bytes alone.
  - *Constrained file count ($m \ll N / (F/c)$)*: Uniform batching degrades as $\Theta(N / (m \cdot F/c))$ (verified $> 130\times$ regret at $N=100{,}000, m=12$), whereas geometric boundaries stay $< 2.5\times$ in $O(\log N)$ files.
- **Additivity Breakdown & Global Coupling**: Standard 1D DP (PEF / Opt-VByte) is exact for sequential cold-cache bytes, **inexact** for SDB's speculative waves (requiring a 2D wave-indexed DP, verified exact on 168/168 exhaustive cases), and non-convex under a global file-count cap (MCKP Lagrangian relaxation can exhibit a duality gap on discrete points).

### 2.2 Empirical Two-Point `(F, c)` Probe Calibration

Each dataset was probed with two real Parquet V2+Zstd writes ($n_1 = 32$, $n_2 = 256$) to estimate per-file fixed overhead $\hat{F}$ and marginal row cost $\hat{c}$, then evaluated against empirical Parquet V2+Zstd sizes across $n \in \{16, 32, 64, 128, 256, 512, 1024\}$:

| Dataset | Rows | Cols | Distinct Bigrams | $\hat{F}$ (B) | $\hat{c}$ (B/row) | $\hat{F}/\hat{c}$ | `auto-fc` base $B$ | Affine Fit MAPE ($n=16..512$) | Affine Fit APE at $n=1024$ |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `h1-optd` (OpenTravelData) | 15,000 | 3 | 1,651 | 971.1 | 12.25 | 79.3 | 64 | **1.88%** | +3.71% |
| `h2-jp` (Geolonia JP addresses) | 15,000 | 3 | 18,114 | 1,429.3 | 17.80 | 80.3 | 64 | **3.80%** | +16.98% |
| `h3-tate` (Tate wide 10-col) | 15,000 | 10 | 1,518 | 4,454.0 | 70.34 | 63.3 | 64 | **2.55%** | +16.40% |
| `stress-front` | 4,096 | 3 | 8 | 1,029.9 | 5.60 | 184.0 | 256 | **2.56%** | +7.92% |
| `stress-back` | 4,096 | 3 | 8 | 1,037.9 | 5.60 | 185.4 | 256 | **2.46%** | +7.65% |
| `stress-skew` | 4,096 | 3 | 228 | 1,097.6 | 12.70 | 86.4 | 64 | **1.89%** | +9.55% |

**Calibration takeaways**:
1. Across $n \in [16, 512]$, the two-point affine model predicts real Parquet V2+Zstd chunk sizes with **1.88%–3.80% MAPE**.
2. At $n = 1024$, Zstd dictionary/cross-row compression becomes sub-linear ($\alpha < 1$), causing the affine model to **overestimate** large chunk sizes by **16.4%–17.0%** on `h2-jp` and `h3-tate`. This systematically biases `auto-fc` toward overly small chunks when large chunks compress well.
3. *Instrumentation note*: During the Phase 2 run, `measureSdbFootprint` and `evalSuite` in `run-phase2.mjs` checked dot-prefixed paths (`".terms/"`, `".filters/"`, `".rare/"`) whereas SDB's `tableFolder()` writes slash-delimited folders (`"/terms/"`, `"/filters/"`, `"/rare/"`). That left `calibration.byB` empty (`evaluatedMultiChunkQueries: 0`) and zeroed the component breakdown (`dictBytes`/`filterBytes`) on SDB rows in `summary.json`, without affecting total bytes, reads, rounds, footprint totals, or prototype component breakdowns. The path filter bug has been fixed in [`experiments/run-phase2.mjs`](./experiments/run-phase2.mjs) for future runs.

---

## 3. Experimental Setup & Correctness Verification

All datasets, query seeds (`TRAIN_SEED=20260131`, `HOLDOUT_SEED=20260231`, `STRATIFIED_SEED=20260331`), budgets (`B1=2,000`, `B2=95,000`, `B3=unbounded`), and network profiles (`N1`–`N4`) followed the frozen plan in [`evaluation-plan.md`](./evaluation-plan.md). None of the exploratory datasets (MoMA, Aozora, `benchmarks/synthetic.mjs`) were reused.

- **Exactness & Cursor Immutability**: Every query across all rules, budgets, and page sizes was checked against a brute-force reference scan of the raw CSV, plus cursor replay immutability.
  - **All batched SDB rules (`auto-current`, `auto-fc`, `fixed-32..2048`) and all prototype rules**: **100% exact ID set AND exact `order: ["id"]` preservation** on every single query.
  - **Discovery on `unbatched` + `filterBy`**: When `postingRows` is omitted and `filterBy` is configured, SDB's `splitFiltered` splits terms larger than 64 KiB into `hot/` category hash buckets and concatenates buckets without global re-sorting when `where` is omitted. On `h1-optd`, `unbatched` returned the exact ID set out of `id` order on **2/49** unseen queries (`"airpo"`, `"irpo"`) and **6/50** stratified queries. On `h3-tate`, it returned out-of-order results on **5/49** unseen queries (`"ain"`, `"s "`, `"tl"`, `"it"`, `"ro"`) and **12/50** stratified queries. On filtered queries (`where` present) and on `h2-jp`, order was 100% preserved. This behavior is pre-existing in SDB and should be tracked in a separate issue/PR.

---

## 4. Local Payload Measurements (Real Disk Parquet V2+Zstd, Zero Network Emulation)

> **Scope note**: All byte counts, request counts, wave rounds, index sizes, build times, and memory figures in this section come from real local Parquet V2+Zstd builds (`buildProject` for SDB rules; real `hyparquet` + Zstd Parquet files for prototype rules). Wall-clock latency under network RTT and bandwidth constraints is reported separately in Section 5.

### 4.1 Real SDB Global Rules — Default Budget B2 (`maxFiles = 95,000`, $K = 20$ Unseen Mix)

#### `h1-optd` (OpenTravelData, 15k narrow multilingual rows, 49 unseen queries)

| Rule | Chosen $B$ | Files | Index (MB) | Manifest (B) | Build (ms) | Peak RSS (MB) | First-Page (B) | Balanced $q=0.5$ (B) | Full Scan (B) | Filtered 1st (B) | Reads (1st/Full) | Mean 1st Rounds | vs `auto-current` 1st | Worst Single-Query 1st vs `auto-current` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `unbatched` | — | 187 | 2.73 | 2,573 | 1,144 | 216 | 1,619,550 | 1,619,550 | 1,619,550 | 743,405 | 182 / 182 | 1.92 | 2.221× | 6.88× (`airpo`) |
| `auto-current` | **256** | 1,064 | 3.68 | 2,372 | 1,123 | 312 | **729,305** | **730,603** | 1,087,654 | 488,142 | 166 / 260 | 2.31 | 1.000× | 1.00× |
| `auto-fc` | **64** | 3,510 | 6.34 | 2,377 | 2,317 | 377 | 819,693 | 828,005 | 1,519,440 | 594,535 | 255 / 641 | 2.96 | **1.124×** | 1.71× (`airfi`) |
| `fixed-32` | 32 | 6,738 | 9.51 | 2,377 | 4,480 | 378 | 866,297 | 886,225 | 1,953,721 | 659,026 | 352 / 1,126 | 3.33 | 1.188× | 1.98× (`ort b`) |
| `fixed-128` | 128 | 1,896 | 4.61 | 2,393 | 1,585 | 373 | 789,159 | 792,706 | 1,274,769 | 566,013 | 198 / 390 | 2.65 | 1.082× | 1.67× (`airfi`) |
| `fixed-256` *(best 1st/q0.5)* | 256 | 1,064 | 3.68 | 2,293 | 1,223 | 371 | 725,434 | 726,732 | 1,083,783 | 486,562 | 166 / 260 | 2.31 | 0.995× | 1.00× |
| `fixed-512` *(best full)* | 512 | 609 | 3.15 | 2,288 | 3,333 | 383 | 759,001 | 760,251 | **1,032,262** | **453,649** | 148 / 192 | 2.00 | 1.041× | 1.86× (`oo`) |
| `fixed-1024` | 1024 | 390 | 2.87 | 2,303 | 1,004 | 387 | 892,070 | 892,070 | 1,080,451 | 464,887 | 145 / 164 | 1.96 | 1.223× | 2.74× (`sz`) |
| `fixed-2048` | 2048 | 298 | 2.71 | 2,303 | 797 | 390 | 1,028,153 | 1,028,153 | 1,122,632 | 508,113 | 143 / 149 | 1.92 | 1.410× | 4.25× (`oo`) |

*(Note: `auto-current` and `fixed-256` have identical posting files; the tiny 3,871 B total difference is 79 B × 49 queries in `manifest.json` storing `postingRows` auto metadata.)*

#### `h2-jp` (Geolonia Japanese Addresses, 15k clustered CJK rows, 46 unseen queries)

| Rule | Chosen $B$ | Files | Index (MB) | Manifest (B) | Build (ms) | Peak RSS (MB) | First-Page (B) | Balanced $q=0.5$ (B) | Full Scan (B) | Filtered 1st (B) | Reads (1st/Full) | Mean 1st Rounds | vs `auto-current` 1st | Worst Single-Query 1st vs `auto-current` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `unbatched` | — | 146 | 2.36 | 2,112 | 882 | 266 | 1,856,431 | 1,856,431 | 1,856,431 | 828,163 | 222 / 222 | 1.89 | 1.484× | 3.65× (`幌市`) |
| `auto-current` | **256** | 509 | 2.92 | 2,370 | 869 | 285 | 1,251,133 | 1,251,138 | 1,266,314 | 561,581 | 222 / 229 | 1.89 | 1.000× | 1.00× |
| `auto-fc` *(best 1st/q0.5)* | **64** | 1,762 | 4.45 | 2,278 | 1,403 | 357 | **1,174,938** | **1,177,715** | 1,248,555 | 554,276 | 228 / 269 | 1.96 | **0.939×** | 1.05× (`奈川県横浜市`) |
| `fixed-32` | 32 | 3,822 | 6.83 | 2,278 | 5,612 | 374 | 1,176,320 | 1,190,506 | 1,312,331 | 576,797 | 237 / 328 | 2.07 | 0.940× | 1.13× (`森県弘前市大字`) |
| `fixed-128` *(best full)* | 128 | 906 | 3.42 | 2,291 | 1,178 | 375 | 1,193,574 | 1,194,374 | **1,234,805** | **547,816** | 224 / 244 | 1.93 | 0.954× | 1.01× (`不存在88`) |
| `fixed-256` | 256 | 509 | 2.92 | 2,291 | 849 | 388 | 1,247,499 | 1,247,504 | 1,262,680 | 560,001 | 222 / 229 | 1.89 | 0.997× | 1.00× |
| `fixed-512` | 512 | 346 | 2.70 | 2,291 | 898 | 398 | 1,301,945 | 1,301,945 | 1,301,945 | 566,757 | 222 / 222 | 1.89 | 1.041× | 1.72× (`奈川`) |
| `fixed-1024` | 1024 | 299 | 2.64 | 2,306 | 772 | 392 | 1,292,101 | 1,292,101 | 1,292,101 | 568,973 | 222 / 222 | 1.89 | 1.033× | 1.71× (`奈川`) |
| `fixed-2048` | 2048 | 281 | 2.61 | 2,306 | 806 | 386 | 1,313,716 | 1,313,716 | 1,313,716 | 592,171 | 222 / 222 | 1.89 | 1.050× | 1.71× (`奈川`) |

#### `h3-tate` (Tate Artworks, 15k wide 10-column rows, 49 unseen queries)

| Rule | Chosen $B$ | Files | Index (MB) | Manifest (B) | Build (ms) | Peak RSS (MB) | First-Page (B) | Balanced $q=0.5$ (B) | Full Scan (B) | Filtered 1st (B) | Reads (1st/Full) | Mean 1st Rounds | vs `auto-current` 1st | Worst Single-Query 1st vs `auto-current` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `unbatched` | — | 757 | 25.08 | 9,393 | 6,635 | 385 | 4,429,015 | 4,429,015 | 4,429,015 | 1,548,805 | 207 / 207 | 1.88 | 1.337× | 12.27× (`s `) |
| `auto-current` | **64** | 6,743 | 58.67 | 3,391 | 9,848 | 377 | 3,313,407 | 3,550,870 | 6,835,983 | 1,210,343 | 410 / 797 | 3.35 | 1.000× | 1.00× |
| `auto-fc` | **64** | 6,743 | 58.67 | 3,296 | 9,200 | 430 | 3,308,752 | 3,546,215 | 6,831,328 | 1,208,443 | 410 / 797 | 3.35 | 0.999× | 1.00× |
| `fixed-32` | 32 | 12,544 | 80.60 | 3,298 | 23,931 | 421 | 4,229,422 | 4,607,786 | 9,244,845 | 1,310,820 | 668 / 1,443 | 3.69 | 1.276× | 1.55× (`w of`) |
| `fixed-128` | 128 | 3,842 | 46.04 | 3,312 | 6,301 | 453 | 2,823,936 | 2,992,779 | 5,436,649 | 1,004,089 | 277 / 467 | 2.94 | 0.852× | 1.43× (`of h`) |
| `fixed-256` | 256 | 2,425 | 38.53 | 3,312 | 4,752 | 439 | 2,696,690 | 2,816,109 | 4,696,993 | **990,219** | 211 / 303 | 2.63 | 0.814× | 1.80× (`vie`) |
| `fixed-512` *(best 1st/q0.5)* | 512 | 1,701 | 33.87 | 3,312 | 3,933 | 465 | **2,561,367** | **2,707,016** | 4,203,589 | 1,043,891 | 174 / 220 | 2.37 | **0.773×** | 2.72× (`vie`) |
| `fixed-1024` | 1024 | 1,331 | 30.76 | 3,328 | 3,731 | 429 | 2,893,991 | 2,995,201 | 4,073,936 | 1,313,171 | 156 / 178 | 2.14 | 0.873× | 4.43× (`titled (`) |
| `fixed-2048` *(best full)* | 2048 | 1,161 | 29.02 | 3,328 | 3,458 | 434 | 3,522,129 | 3,564,871 | **4,033,876** | 1,524,125 | 146 / 153 | 1.98 | 1.063× | 7.46× (`s `) |

**Key SDB takeaways**:
- `auto-current` lands within **0.5%** (`h1-optd`) and **6.5%** (`h2-jp`) of the best feasible fixed $B$, while cutting first-page bytes by **32.6%–55.0%** vs `unbatched`.
- On wide 10-column `h3-tate`, *both* `auto-current` and `auto-fc` pick $B = 64$ (1.294× `fixed-512`) and generate 6,743 files (58.7 MB vs 33.9 MB at $B=512$). Why? Because multi-bigram / filtered queries with low selectivity scan multiple chunks per page, and at $B = 64$ speculative waves (`1, 2, 4, 8`) read many 9.4 KB files whose fixed overhead ($\hat{F} = 4{,}454\text{ B}$) and Zstd inefficiency compound rapidly.
- Stratified suites confirmed the same ranking (`auto-fc` vs `auto-current`: **1.043×** on `h1-optd`, **0.910×** on `h2-jp`, **0.999×** on `h3-tate`; `fixed-256` was **0.821×** on `h3-tate`).
- Page-size sensitivity ($K \in \{10, 20, 50\}$) did not reverse any ordering: on `h1-optd`, `auto-fc` regressed at all three $K$ (+10.4% at $K=10$, +12.4% at $K=20$, +14.1% at $K=50$); on `h2-jp`, totals were invariant across $K \in \{10, 20, 50\}$; on `h3-tate`, `auto-current` and `auto-fc` tied at $B=64$ across all $K$ (`2.99 MB -> 3.31 MB -> 3.94 MB`).

### 4.2 Real Parquet V2+Zstd Prototype Rules (Apples-to-Apples vs `proto-auto-fc`, B2)

> **Important methodological note**: The prototype index uses a lighter 128 B manifest and a fixed hash-bucket dictionary layout rather than SDB's `batchPlan`. On `h2-jp` (18,114 CJK bigrams), SDB's `.terms` + `.rare` shared hash buckets read ~25–31 KB even on zero-match queries vs ~7–11 KB in the prototype. Therefore, prototype rules are evaluated **strictly apples-to-apples against `proto-auto-fc`** (identical container, dictionary, and `.filters` layout), never by comparing raw totals against SDB builds.

| Dataset | Prototype Rule | Files (vs base) | Index (MB) | Dict (KB) | Peak Buf (rows) | First-Page (B) (vs base) | $q=0.5$ (B) (vs base) | Full Scan (B) (vs base) | Filtered 1st (vs base) | Worst Unseen 1st Ratio | Worst Filtered 1st Ratio |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `h1-optd` | `proto-auto-fc` ($B=64$) | 3,358 (1.00×) | 6.46 | 9.8 | 362 | 975,034 (1.000×) | 983,664 (1.000×) | 1,710,322 (1.000×) | 1.000× | 1.00× | 1.00× |
| `h1-optd` | `proto-fixed-128` | 1,760 (0.52×) | 4.71 | 10.4 | 426 | 835,387 (0.857×) | 839,107 (0.853×) | 1,350,806 (0.790×) | 0.785× | 1.50× (`zo`) | 1.06× (`cy`) |
| `h1-optd` | `per-token-budget` | 1,033 (0.31×) | 3.88 | 11.3 | 512 | 735,125 (0.754×) | 736,006 (0.748×) | 1,097,868 (0.642×) | 0.627× | 2.23× (`irpo`) | 1.58× (`cy`) |
| `h1-optd` | `per-token-oracle` | 2,102 (0.63×) | 5.00 | 11.4 | 512 | 725,176 (0.744×) | 728,074 (0.740×) | 1,444,659 (0.845×) | 0.675× | 2.16× (`chongji`) | 1.58× (`cy`) |
| `h1-optd` | **`var-geom-seq`** | **1,170 (0.35×)** | 3.99 | 9.8 | 2,048 | **740,118 (0.759×)** | **749,427 (0.762×)** | **1,100,121 (0.643×)** | **0.675×** | **1.00× (`airpo`)** | **1.00× (`yk`)** |
| `h1-optd` | `var-geom-spec` | 1,170 (0.35×) | 4.00 | 9.8 | 2,048 | 747,073 (0.766×) | 754,693 (0.767×) | 1,100,330 (0.643×) | 0.675× | 1.32× (`e a`) | 1.00× (`yk`) |
| `h1-optd` | `var-dp-train` | 1,043 (0.31×) | 3.83 | 13.1 | 5,599 | 764,238 (0.784×) | 804,834 (0.818×) | 1,101,572 (0.644×) | 0.670× | 2.27× (`chongji`) | 1.18× (`cy`) |
| `h2-jp` | `proto-auto-fc` ($B=64$) | 1,872 (1.00×) | 4.76 | 144.6 | 114 | 569,104 (1.000×) | 572,010 (1.000×) | 646,217 (1.000×) | 1.000× | 1.00× | 1.00× |
| `h2-jp` | `proto-fixed-128` | 1,017 (0.54×) | 3.69 | 142.9 | 128 | 600,998 (1.056×) | 601,824 (1.052×) | 644,595 (0.997×) | 1.211× | 1.77× (`県秋田市`) | 3.05× (`大分`) |
| `h2-jp` | `per-token-budget` | 733 (0.39×) | 3.33 | 156.0 | 178 | 683,908 (**1.202×**) | 684,252 (1.196×) | 723,978 (1.120×) | 1.382× | **2.80× (`郡大`)** | **3.32× (`浜市`)** |
| `h2-jp` | `per-token-oracle` | 970 (0.52×) | 3.62 | 156.7 | 178 | 675,495 (**1.187×**) | 679,219 (1.187×) | 747,440 (1.157×) | 1.372× | **2.80× (`郡大`)** | **3.33× (`浜市`)** |
| `h2-jp` | **`var-geom-seq`** | 1,247 (0.67×) | 3.98 | 144.6 | 218 | **564,973 (0.993×)** | **568,361 (0.994×)** | **615,147 (0.952×)** | 1.000× | 1.00× (`奈川県横浜市`) | 1.01× (`大分`) |
| `h2-jp` | `var-geom-spec` | 1,247 (0.67×) | 3.98 | 144.6 | 218 | 565,019 (0.993×) | 568,407 (0.994×) | 615,193 (0.952×) | 1.000× | 1.00× (`奈川県横浜市`) | 1.01× (`大分`) |
| `h2-jp` | `var-dp-train` | 1,215 (0.65×) | 3.96 | 163.0 | 378 | 607,257 (**1.067×**) | 617,985 (1.080×) | 654,704 (1.013×) | 1.074× | 1.13× (`qwzx44`) | 1.12× (`愛知県名古屋市`) |
| `h3-tate` | `proto-auto-fc` ($B=64$) | 6,574 (1.00×) | 58.65 | 8.6 | 1,024 | 3,046,235 (1.000×) | 3,285,974 (1.000×) | 6,576,280 (1.000×) | 1.000× | 1.00× | 1.00× |
| `h3-tate` | `proto-fixed-128` | 3,651 (0.56×) | 45.87 | 8.8 | 1,024 | 2,602,910 (0.854×) | 2,773,644 (0.844×) | 5,202,282 (0.791×) | 0.841× | 1.74× (`k,`) | 1.71× (`uys`) |
| `h3-tate` | `per-token-budget` | 2,529 (0.38×) | 39.93 | 10.2 | 1,024 | 2,466,732 (0.810×) | 2,614,452 (0.796×) | 4,576,327 (0.696×) | 0.835× | 2.29× (`s `) | 3.99× (`19`) |
| `h3-tate` | `per-token-oracle` | 3,856 (0.59×) | 45.34 | 10.6 | 2,587 | 2,573,116 (0.845×) | 2,722,196 (0.828×) | 4,719,283 (0.718×) | 0.846× | **11.26× (`tl`)** | 4.00× (`19`) |
| `h3-tate` | **`var-geom-seq`** | **2,213 (0.34×)** | 36.66 | 8.5 | 1,812 | **2,252,952 (0.740×)** | **2,429,222 (0.739×)** | **4,099,779 (0.623×)** | **0.860×** | **2.94× (`vie`\|attr)** | **3.57× (`ter`\|attr)** |
| `h3-tate` | `var-geom-spec` | 2,213 (0.34×) | 36.66 | 8.5 | 2,960 | 2,368,708 (0.778×) | 2,493,423 (0.759×) | 4,099,710 (0.623×) | **1.039×** | **2.94× (`vie`\|attr)** | **3.57× (`ter`\|attr)** |
| `h3-tate` | `var-dp-train` | 2,034 (0.31×) | 35.18 | 11.2 | 3,471 | 2,433,512 (0.799×) | 2,610,032 (0.794×) | 3,967,859 (0.603×) | **1.121×** | **11.27× (`tl`)** | **5.26× (`ter`\|attr)** |

### 4.3 Tight File Budget B1 (`maxFiles = 2,000`) & Unbounded B3

Under B3 (`maxFiles = null`), `auto-current` and `auto-fc` behaved identically to B2 (`95,000` files) on all three holdouts because neither hit the B2 cap. Under tight budget **B1 (`maxFiles = 2,000`)**, the file budget constraint became decisive:

| Dataset | Rule (B1: `maxFiles = 2,000`) | Chosen $B$ | Files | Index (MB) | First-Page (B) | Full Scan (B) | Notes |
|---|---|---:|---:|---:|---:|---:|---|
| `h1-optd` | `auto-current` / `auto-fc` | 512 / 512 | 609 | 3.15 | 762,872 / 759,001 | 1,036,133 / 1,032,262 | Both safely doubled to $B=512$ |
| `h1-optd` | `fixed-64` *(forced small $B$)* | 64 | 1,016 | 3.98 | **1,956,593 (2.56×)** | **4,438,522 (4.28×)** | Overflowed into shared buckets! |
| `h1-optd` | `proto-auto-fc` vs `var-geom-seq` | 128 vs geom(64) | 1,760 vs **1,170** | 4.71 vs 4.00 | 835,242 vs **740,134 (-11.4%)** | 1,350,661 vs **1,100,229** | Geometric kept $b_0=64$ within cap |
| `h2-jp` | `auto-current` / `auto-fc` | 256 / 128 | 509 / 906 | 2.92 / 3.42 | 1,251,133 / 1,193,574 | 1,266,314 / 1,234,805 | `auto-fc` doubled $64 \to 128$ |
| `h2-jp` | `fixed-64` *(forced small $B$)* | 64 | 1,017 | 3.63 | 1,310,458 (+4.7%) | 1,469,404 (+16.0%) | Worse than `auto-fc` ($B=128$) |
| `h2-jp` | `proto-auto-fc` vs `var-geom-seq` | 64 vs geom(64) | 1,872 vs **1,247** | 4.76 vs 3.98 | 569,104 vs **564,973 (-0.7%)** | 646,217 vs **615,147** | Both fit under 2,000 files |
| `h3-tate` | `auto-current` / `auto-fc` | 1024 / 1024 | 793 | 28.79 | 3,075,820 / 3,072,635 | 4,255,765 / 4,252,580 | Both safely doubled $64 \to 1024$ |
| `h3-tate` | `fixed-64` *(forced small $B$)* | 64 | 1,001 | 31.53 | **17,366,378 (5.65×)** | **38,865,727 (9.13×)** | Catastrophic shared-bucket collapse |
| `h3-tate` | `fixed-256` *(forced $B=256$)* | 256 | 993 | 31.59 | **5,489,117 (1.78×)** | **8,995,213 (2.11×)** | Still overflowed shared buckets |
| `h3-tate` | `proto-auto-fc` vs `var-geom-seq` | 256 vs geom(64) | 1,951 vs 1,951 | 37.38 vs 35.83 | 2,478,721 vs **2,265,436 (-8.6%)** | 4,436,884 vs **4,112,234** | Geometric preserved $b_0=64$ |

**Takeaway**: SDB's existing `postingRows: "auto"` budget-doubling guard (`choosePostingRows`) successfully prevented the catastrophic 5.65×–9.13× shared-bucket collapse seen when manually forcing `postingRows: 64` on `h3-tate` under `B1`.

### 4.4 Stress Datasets (`stress-front`, `stress-back`, `stress-skew`)

- **`stress-skew` (Zipfian multi-frequency, 4,096 rows)**: Confirmed every holdout trend. `auto-current` ($B=256$, 473,564 B first-page, 752,351 B full) cleanly beat `auto-fc` ($B=64$, 547,292 B, **+15.6%** first-page, **+52.3%** full-scan). Among prototypes, `var-geom-seq` cut bytes by **-26.1%** first-page and **-40.8%** full-scan vs `proto-auto-fc` while cutting files 2.44× (`577` vs `1,405`), and `var-geom-spec` regressed +2.9% vs `var-geom-seq`.
- **`stress-front` vs `stress-back` (4,096 rows, honest negative/methodological note)**: In the real SDB run, `stress-front` and `stress-back` yielded nearly identical query bytes (`auto-current`: 48,721 B vs 48,899 B; `auto-fc`: 41,373 B vs 41,316 B) because query `"abxy"` contains bigram `"xy"` ($df = 512$, 100% match rate), and SDB's rarest-bigram planner selected `"xy"` rather than scanning `"ab"` ($df = 4,096$, 12.5% match rate). That demonstrates an important practical nuance: SDB's rarest-bigram selection neutralizes front/back positional skew whenever a query contains a selective bigram, whereas positional skew *does* bite on filtered queries and short/low-selectivity queries where all bigrams are dense (as verified directly on `h3-tate` filtered queries and in [`verify.test.mjs`](./verify.test.mjs) Test 3).

---

## 5. Controlled Localhost HTTP/1.1 & HTTP/2 Experiments

> **Scope note**: Latency and transfer-byte numbers below come from controlled localhost HTTP/1.1 (`maxSockets = 6`) and HTTP/2 (`maxConcurrentStreams = 32`, ephemeral TLS) benchmarks with per-request RTT and shared downstream bandwidth shaping (5 alternating trials per profile, first warm-up discarded, 15 stratified queries per trial, plus a warm-cache session run). They capture network RTT, connection-pool queuing, and browser-like cache reuse, without modeling real CDN edge variance or geographic routing. **Header accounting caveat**: HTTP/1.1 header bytes sum `res.rawHeaders` + status line/CRLFs (uncompressed response headers only), whereas HTTP/2 header bytes in [`http-bench.mjs`](./experiments/http-bench.mjs) are **estimated** from uncompressed response header name/value lengths plus a 9-byte `HEADERS` frame prefix — actual post-HPACK compressed HTTP/2 wire bytes were not measured.

### 5.1 Cold First-Page Latency (p50 / p95 / p99 in ms) Across N1–N4

| Dataset | Profile | `unbatched` p50 / p95 | `auto-current` p50 / p95 | `auto-fc` p50 / p95 (vs auto) | `fixed-32` p50 / p95 | `fixed-512` p50 / p95 | `proto-auto-fc` p50 / p95 | `var-geom-seq` p50 / p95 (vs proto) |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `h1-optd` | N1 (15ms/50M, H2) | 53.6 / 64.1 | 49.7 / **82.4** | 49.6 / 100.8 (**+22.3%**) | 65.2 / 117.5 | 50.7 / **66.5** | 48.2 / 100.6 | 48.3 / 96.7 (-3.9%) |
| `h1-optd` | N2 (40ms/20M, H2) | 138.6 / 161.3 | 127.5 / **212.5** | 127.4 / 256.8 (**+20.8%**) | 166.7 / 303.6 | 128.6 / **172.1** | 125.7 / 256.2 | 125.0 / 254.4 (-0.7%) |
| `h1-optd` | N3-H1 (80ms/10M, H1/6) | 274.1 / 354.8 | 253.6 / **423.4** | 252.7 / 513.7 (**+21.3%**) | 333.6 / 752.5 | 255.7 / **341.4** | 249.7 / 511.9 | 249.2 / 504.4 (-1.5%) |
| `h1-optd` | N3-H2 (80ms/10M, H2) | 274.9 / 317.4 | 253.7 / **422.6** | 252.6 / 511.9 (**+21.1%**) | 332.9 / 602.8 | 255.9 / **340.8** | 249.8 / 510.4 | 249.7 / 504.6 (-1.1%) |
| `h1-optd` | N4-H1 (200ms/2M, H1/6) | 756.5 / 966.7 | 657.3 / **1,100.9** | 650.9 / 1,344.4 (**+22.1%**) | 852.4 / 1,935.8 | 666.4 / **888.4** | 640.6 / 1,347.3 | 640.3 / 1,308.4 (-2.9%) |
| `h2-jp` | N1 (15ms/50M, H2) | 55.9 / 60.0 | 52.4 / **58.8** | 52.1 / 68.0 (**+15.6%**) | 52.8 / 83.3 | 52.5 / 64.0 | 49.5 / 64.5 | 49.5 / 63.8 (-1.1%) |
| `h2-jp` | N2 (40ms/20M, H2) | 141.6 / 150.5 | 133.7 / **142.6** | 133.1 / 172.4 (**+20.9%**) | 133.5 / 214.5 | 134.3 / **142.3** | 126.8 / 165.6 | 127.0 / 165.2 (-0.2%) |
| `h2-jp` | N3-H1 (80ms/10M, H1/6) | 282.3 / 294.7 | 266.7 / **277.0** | 265.6 / 343.8 (**+24.1%**) | 266.4 / 427.7 | 266.8 / 278.0 | 252.3 / 330.0 | 252.3 / 329.3 (-0.2%) |
| `h2-jp` | N3-H2 (80ms/10M, H2) | 281.2 / 293.3 | 265.6 / **276.8** | 265.5 / 344.3 (**+24.4%**) | 265.9 / 427.9 | 266.6 / **276.6** | 252.4 / 330.1 | 252.1 / 330.1 (0.0%) |
| `h2-jp` | N4-H1 (200ms/2M, H1/6) | 792.0 / 846.6 | 716.0 / **771.3** | 714.0 / 908.1 (**+17.7%**) | 716.4 / 1,123.8 | 721.0 / **769.5** | 648.6 / 842.3 | 653.5 / 836.7 (-0.7%) |
| `h3-tate` | N1 (15ms/50M, H2) | 65.5 / 92.0 | 67.4 / 155.7 | 67.3 / 156.1 (+0.3%) | 69.0 / 198.0 | 56.7 / **85.6** | 64.8 / 153.1 | 66.1 / 137.8 (-10.0%) |
| `h3-tate` | N2 (40ms/20M, H2) | 165.8 / 222.9 | 173.9 / 400.7 | 173.7 / 401.6 (+0.2%) | 179.0 / 494.9 | 144.0 / **215.9** | 170.3 / 400.7 | 170.3 / 351.0 (-12.4%) |
| `h3-tate` | N3-H1 (80ms/10M, H1/6) | 323.9 / 437.1 | 345.5 / **936.0** | 344.5 / 936.2 (0.0%) | 352.3 / **1,426.6** | 283.8 / **426.5** | 340.6 / 928.5 | 340.7 / 696.1 (-25.0%) |
| `h3-tate` | N3-H2 (80ms/10M, H2) | 323.0 / 436.7 | 344.5 / **801.8** | 345.1 / 798.2 (-0.4%) | 348.3 / **981.8** | 283.7 / **425.5** | 340.8 / 797.1 | 340.5 / 695.4 (-12.8%) |
| `h3-tate` | N4-H1 (200ms/2M, H1/6) | 1,006.0 / 1,565.4 | 905.6 / 2,634.5 | 904.4 / 2,633.4 (0.0%) | 923.6 / 3,853.8 | 803.2 / **1,304.5** | 890.0 / 2,617.7 | 893.4 / 2,041.2 (-22.0%) |

### 5.2 Key HTTP Findings

1. **Why byte-optimal small $B$ regresses real tail latency**: On `h2-jp`, `auto-fc` ($B=64$) saved 4.6% estimated total transfer bytes over `auto-current` ($B=256$) (413.5 KB vs 433.5 KB on N2, payload + estimated headers), **yet regressed p95 latency by +20.9% on N2 and +24.1% on N3-H1** because sparse queries required an extra RTT wave!
2. **HTTP/1.1 6-connection queuing under SDB's `width = 8` speculative wave**: On `h3-tate` under identical 80 ms / 10 Mbps network parameters (`N3-mobile4g-h1` vs `N3-mobile4g-h2`), `auto-current` ($B=64$, 129 requests) jumped from **801.8 ms (H2)** to **936.0 ms (H1)** (+16.7% queuing penalty), and `fixed-32` (223 requests) jumped from **981.8 ms (H2)** to **1,426.6 ms (H1)** (+45.3%!). In contrast, `fixed-512` (50 requests) showed **virtually no H1/H2 queuing penalty** (**426.5 ms H1 vs 425.5 ms H2**, a 1.0 ms / +0.2% difference) and beat `auto-current` by **2.2× on H1** and **1.9× on H2**.
3. **Sequential `var-geom-seq` vs `fixed-512` on wide rows**: On `h3-tate`, `var-geom-seq` cut estimated transfer bytes to 672.9 KB (vs 993.4 KB for `proto-auto-fc` and 796.2 KB for `fixed-512`) and avoided H1/H2 queuing (**696.1 ms H1 vs 695.4 ms H2**, a 0.7 ms / +0.1% difference), **yet still trailed `fixed-512` by +63% on N2/N3 p95 latency** because sequential `width = 1` fetches pay extra serial RTT rounds on low-selectivity queries.
4. **Warm-cache session reuse**: Replaying the 15-query session with SDB's in-memory client cache eliminated 100% of repeat manifest/dictionary/filter fetches, dropping warm p95 latency to **1.4–18.5 ms** and saving **13%–62%** of estimated session transfer bytes (`h1-optd` `auto-current`: 84.7 KB warm vs 221.4 KB cold; `h2-jp`: 194.5 KB vs 433.5 KB; `h3-tate`: 926.7 KB vs 1,068.0 KB).

---

## 6. Pre-Registered Acceptance Evaluation (`evaluation-plan.md` §6)

Applying the frozen thresholds strictly without post-hoc adjustment:

| Candidate Rule | Pre-Registered Bar | `h1-optd` | `h2-jp` | `h3-tate` | Overall Verdict |
|---|---|---|---|---|---|
| `auto-fc` (SDB global rule) | $\ge 15\%$ first-page or balanced byte gain on $\ge 2/3$ holdouts; $\le 5\%$ regression on full bytes, N2/N3 p95; $\le 1.5\times$ build time | **FAIL** (+12.4% 1st, +39.7% full, +20.8% N2 p95, 2.06× build) | **FAIL** (-6.1% 1st < 15%, +20.9% N2 p95, 1.62× build) | **FAIL** (-0.1%, tied at $B=64$) | **REJECT** |
| `var-geom-seq` (vs `proto-auto-fc`) | $\ge 15\%$ byte gain on $\ge 2/3$ holdouts OR $\ge 2\times$ file cut under tight cap, **and** $\le 5\%$ regressions + justify format/reader complexity | **PASS bytes/files** (-24.1% 1st, -35.7% full, 2.87× files, 0.99× N2 p95) | **FAIL gain bar** (-0.7% 1st, -4.8% full, 1.50× files) | **MIXED** (-26.0% 1st, 2.97× files, 0.88× N2 p95, **but 2.94×–3.57× filtered regression** & slower than `fixed-512` on HTTP p95) | **REJECT AS DEFAULT** (keep as researched option for tight-budget future work) |
| `var-geom-spec` (vs `proto-auto-fc`) | Same as above | Worse than `var-geom-seq` (1.32× worst query) | Same as `var-geom-seq` (-0.7%) | **FAIL** (+3.9% filtered total, 2.94×–3.57× worst filtered, 2,960 buffered rows) | **REJECT** |
| `per-token-budget` (vs `proto-auto-fc`) | $\ge 15\%$ gain on $\ge 2/3$ holdouts with $\le 5\%$ regressions | -24.6% 1st, **2.23× worst query**, +16% stratified | **FAIL** (**+20.2% 1st**, 2.80× worst query) | -19.0% 1st, 2.29× unseen / 3.99× filtered | **REJECT** |
| `per-token-oracle` / `var-dp-train` | Must outperform workload-free rules on unseen queries without severe regressions | **FAIL** (2.16×–2.27× worst query; trails `var-geom-seq` on `var-dp-train`) | **FAIL** (+18.7% / +6.7% 1st regression) | **FAIL** (**11.26× worst query `"tl"`**, 4.00×–5.26× filtered, +30% dict) | **REJECT** |

---

## 7. Decision Framework: Keep, Change, or Require Workload Info?

### 7.1 When to Keep `postingRows: "auto"` (Default Recommendation)
Keep `postingRows: "auto"` as SDB's default for narrow-to-medium schemas (`h1-optd`, `h2-jp`, typical catalog/directory indexes) and general paginated apps where query selectivity and continuation depth are unknown at build time:
- Within **0.5%–6.5%** of the best fixed $B$ on narrow/medium schemas (`h1-optd`, `h2-jp`).
- Preserves **100% exact `order` semantics** (unlike `unbatched + filterBy`) and **safely adapts to tight host file limits** (`B1`, preventing 5.65×–9.13× shared-bucket collapse).
- Zero format complexity, zero extra dictionary metadata, low build time, and predictable HTTP p95 latency.

### 7.2 When to Require Workload Information or Manual Override (`postingRows: <N>` / `sdb optimize`)
No workload-free single-parameter rule can simultaneously be optimal across all row widths, continuation probabilities $q$, and network RTTs:
1. **Wide-payload tables ($\ge 8$–$10$ columns / large $\hat{c}$, like `h3-tate`)**: `auto-current` chose $B=64$, whereas `fixed-512` reduced first-page bytes by **22.7%**, full-scan bytes by **38.5%**, files by **4.0×**, build time by **2.5×**, and HTTP p95 latency by **46%–54%** across N1–N4. Until a future PR improves wide-row `auto` estimation, users with wide tables should evaluate `postingRows: 256` or `512` (e.g., via `sdb optimize` or workload replay).
2. **Full-traversal / export-heavy workloads ($q \ge 0.8$)**: Larger $B$ (`512`–`2048`) strictly dominates on total bytes, file count, and build time (`h1-optd` best full: `fixed-512`; `h3-tate` best full: `fixed-2048`).
3. **High-RTT mobile / 3G networks (`N3-H1`, `N4-H1`)**: Minimizing RTT rounds and staying within HTTP/1.1's 6-connection pool dominates small-chunk byte savings (`fixed-512` cut N4-H1 p95 latency from 2,635 ms to 1,305 ms on `h3-tate` and from 1,101 ms to 888 ms on `h1-optd`).

### 7.3 Recommended Next Research & Engineering Directions (Separate PRs)

Rather than changing chunk-boundary geometry today, our findings point to three concrete, higher-leverage follow-ups (each requiring its own design, implementation PR, and fresh holdout validation):

1. **Decouple shared-vs-dedicated file placement and dictionary sharding from chunk splitting**:
   On `h2-jp` (18,114 CJK bigrams), SDB's `.terms` + `.rare` shared hash buckets accounted for ~50% of query bytes — even zero-match queries read 25–31 KB in SDB vs 7–11 KB in the prototype. Investigating dedicated-vs-shared file placement decisions and `.terms` bucket counts on high-cardinality vocabularies targets a far larger share of transfer bytes than chunk geometry.
2. **Calibrate `auto` for wide rows and RTT rounds**:
   On `h3-tate`, `auto` picked $B = 64$ because its target targets a single fixed byte/row heuristic without accounting for wide-row Parquet fixed overhead ($\hat{F} = 4.45\text{ KB}$), Zstd sub-linear compression at $n \ge 512$, or multi-chunk RTT amplification. Exploring a higher floor or RTT-aware effective overhead $F_{\text{eff}} = F + \text{RTT}\cdot\text{BW}/\text{width}$ for wide rows (validated on a new unseen wide-row holdout) could recover much of the 22.7% byte / 46% p95 latency gap on wide tables without breaking `h1-optd` or `h2-jp`.
3. **Separate bug/behavior review for `unbatched + filterBy` ordering**:
   Verify whether `unbatched` + `filterBy` (`splitFiltered`) returning rows in category-bucket order when `where` is omitted is intentional or should be documented / re-sorted on merge.

---

## 8. Consolidated Inventory of Negative Results, Regressions, and Limitations

- **Negative result 1 (`auto-fc`)**: Theoretically $< 2$-competitive on posting bytes, yet regressed `h1-optd` (+12.4% first, +39.7% full, +20.8% N2 p95, 2.06× build) and `h2-jp` HTTP p95 (+20.9% N2, +24.1% N3) because real queries pay dictionary/filter/RTT costs and Zstd compresses larger chunks sub-linearly.
- **Negative result 2 (Per-token & Training-DP rules)**: Fitting per-token batch sizes or DP boundaries on a disjoint training query split overfit severely on unseen queries (+20.2% total regression on `h2-jp`; 11.26× worst-query regression on `h3-tate`), confirming that per-token optimization should **not** be added to SDB without strong generalization guards.
- **Negative result 3 (`var-geom-spec`)**: Combining geometric chunks with speculative doubling (`1, 2, 4, 8`) compounded read amplification as predicted in `theory.md` §3.2 (regressing `h3-tate` filtered queries by +20.8% vs `var-geom-seq`).
- **Regression on `var-geom-seq`**: Large geometric tail blocks degraded filtered-query pruning up to **3.57×** on `h3-tate` (`"ter"` where `"attributed to"`) and increased peak buffered rows up to **2,048 rows**.
- **Limitations**:
  - Experiments used 15,000-row holdouts (`h1-optd`, `h2-jp`, `h3-tate`) and 4,096-row stress tables; million-row scale behavior (where $m$ hits Cloudflare's 20k/100k file caps more aggressively) was modeled theoretically (Theorem 3) and tested via tight `B1 = 2,000` budgets, not benchmarked at 1M rows.
  - HTTP benchmarks ran on controlled localhost HTTP/1.1 & HTTP/2 with synthetic RTT/BW shaping, not live public CDNs (Cloudflare Pages, S3 + CloudFront) where TLS handshakes, cold edge-cache misses, and TCP slow-start add variance. In addition, HTTP/2 header bytes in `http-bench.mjs` are estimated from uncompressed response header lengths rather than measured post-HPACK compressed wire frames.
  - Prototype variable-chunk / per-token rules were evaluated in a standalone real Parquet V2+Zstd harness (`prototype-index.mjs`) rather than inside SDB's `src/`, so they are strictly compared against `proto-auto-fc` rather than raw SDB totals.
