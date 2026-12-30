# Frozen Evaluation Plan: Inverted-List Partitioning (Issue #131)

**Status**: Pre-registered protocol (Phase 1 — frozen before evaluating any holdout dataset).
**Rule**: No candidate rule formula, threshold, or hyperparameter may be tuned on the holdout datasets or unseen query mix after this protocol is frozen. Any post-hoc variant explored after seeing holdout results must be labeled *exploratory* and evaluated on a fresh unseen dataset before influencing any default decision.

---

## 1. Exploratory Quarantine vs. Holdout Datasets

### 1.1 Quarantined Exploratory Datasets (Excluded from Final Holdout)
The following datasets were inspected during PR #130 (`dced768`) and are strictly **development / calibration only**:
- MoMA Artworks 10,000-row sample (`benchmarks/public.mjs`)
- Aozora Bunko 10,000-row sample (`benchmarks/public.mjs`)
- Synthetic skew benchmark (`benchmarks/synthetic.mjs`)

### 1.2 Unseen Holdout Datasets (Minimum 3 Contrasting Corpora)
Each holdout dataset is pinned by immutable source URL/revision and input CSV SHA-256 recorded in the experiment report. All rows are assigned sequential integer IDs in deterministic order (`id` ascending) unless a dataset specifies a natural ordering column to test clustering.

| ID | Dataset (Unseen Holdout) | Script / Structure | Row Width & Payload | Why Selected |
|---|---|---|---|---|
| **H1 (`optd-por`)** | **OpenTravelData Points of Reference** — `opentraveldata/opentraveldata@4d589d0a8211d085863b0c98591ab7a023dc1aa8` (`opentraveldata/optd_por_public.csv`, `^`-delimited, 15,000-row deterministic sample; `title = name`, `category = country_code`) | Multilingual Latin / Unicode geographic & transport names | Narrow (`id, title, category`) | Tests multilingual bigram skew, multi-word substring verification, and country-code filter pruning on a domain completely distinct from MoMA. |
| **H2 (`jp-addresses`)** | **Geolonia Japanese Addresses** — `geolonia/japanese-addresses@dcf2c3cc819206741368686f17e4092933ae7f69` (`data/latest.csv`, 15,000-row deterministic strided sample preserving natural prefecture/city sort order; `title = 都道府県名 \|\| 市区町村名 \|\| 大字町丁目名`, `category = 都道府県名`) | Japanese Kanji / Kana, short dense strings, strong geographic clustering in row order | Narrow-to-medium, low bytes/row | Tests CJK short-row behavior (Aozora-like regime without overfitting to Aozora) plus strong real-world positional clustering along the index order. |
| **H3 (`tate-wide`)** | **Tate Collection Wide-Payload Catalog** — `tategallery/collection@a51d8afc988ed083557e2950f4d0b644e7719f4a` (`artwork_data.csv`, 15,000-row deterministic sample retaining 10 columns: `id, title, category, artist, medium, creditLine, dateText, dimensions, accession_number, url`) | English prose + structured metadata across 10 projected columns | Wide payload ($\sim 150\text{–}400\text{ B/row}$ compressed) | Tests the opposite regime where marginal row cost $c$ is large, making $F / c$ small ($\le 32$) and magnifying batch over-read and client memory. |
| **S-Stress** | **Deterministic Synthetic Stress Suite** (`stress-front`, `stress-back`, `stress-skew`, 4,096 rows each, reported separately from real holdout totals) | Controlled ground truth | Known $F, c$ | Isolates front- vs back-clustering at constant $(N, \bar{p})$ and heavy-head Zipfian skew under tight `maxFiles`, and verifies model prediction error (MAPE) against controlled ground truth. |

*(Each dataset's exact SHA-256 of the prepared CSV is recorded in the Phase 2 JSON reports for bit-for-bit reproducibility.)*

---

## 2. Frozen Candidate Rules

All candidate rules must preserve **exact semantic equivalence** with `contains()` (identical IDs, identical order, identical `hasMore` and cursor semantics).

| Rule ID | Class | Exact Definition | Metadata / Reader Changes Required? |
|---|---|---|---|
| `unbatched` | Baseline | Omit `postingRows` (whole posting lists). | None |
| `auto-current` | Baseline | Existing #130 rule (`src/plugins/engine/parquet/inverted-build.ts`): single 256-row sample, `batch = floorPow2(min(4096, targetBytes / (10 * bytesPerRow)))`, doubled until `sum(ceil(df / batch)) <= fileBudget`. | None |
| `fixed-32` … `fixed-2048` | Fixed grid | Uniform index-wide `postingRows` $\in \{32, 64, 128, 256, 512, 1024, 2048\}$. | None |
| `auto-fc` | Improved global (workload-free) | Two-point Parquet V2 Zstd sample at $n_1 = 32$ and $n_2 = 256$ (same hash-shuffled sample rows) to estimate fixed overhead $\hat{F} = \max(0, \frac{n_2 S(n_1) - n_1 S(n_2)}{n_2 - n_1})$ and marginal row cost $\hat{c} = \max(1, \frac{S(n_2) - S(n_1)}{n_2 - n_1})$. Select power-of-two nearest to $\text{clamp}(\hat{F} / \hat{c}, 32, 2048)$ (optionally scaled by $\sqrt{\kappa}$ in ablation, with $\kappa = 1$ as primary frozen rule), then double while file demand exceeds `fileBudget`. | None (build-time only) |
| `per-token-budget` | Per-token uniform | Each term $t$ with $\text{df}_t > b_0$ chooses a power-of-two batch size $B_t \in [b_0, 4096]$ where $b_0 = \text{nearestPow2}(\hat{F}/\hat{c})$. Under a tight global file budget $F_{\max}$, allocate file slots $m_t = \lceil \text{df}_t / B_t \rceil$ via Lagrangian / marginal-gain priority (workload-free prior: $w_t \propto 1$ for dedicated-eligible terms; also report a separate `per-token-oracle` variant using training-split query weights $w_t$ and stopping curves to measure the headroom of workload knowledge). | Dictionary stores `batch_rows` per term (e.g., 1 byte `log2(B_t)`). |
| `var-geom-seq` | Variable boundary (workload-free) | Geometric block sizes $b_0 = \text{nearestPow2}(\hat{F}/\hat{c})$, $b_k = b_0 \cdot 2^k$ (truncated at $\text{df}_t$) for terms with $\text{df}_t > b_0$; reader disables speculative doubling (`width = 1`) for paginated calls and uses parallel reads for unlimited `search()`. | Reader computes block boundaries from $(b_0, r=2)$ with $O(1)$ arithmetic (zero extra dictionary bytes!). |
| `var-geom-spec` | Variable boundary (control) | Same geometric blocks as `var-geom-seq` **with** SDB's existing speculative doubling (`1, 2, 4, ..., 32`) left enabled—included specifically to test the theoretical double-exponential regression prediction. | Same as `var-geom-seq`. |
| `var-dp-train` | Variable boundary (workload-informed upper bound) | Per-token additive DP (`dpOptimalAdditive` with empirical/calibrated $s(b)$ and stopping CDF estimated on a disjoint **training query split**), evaluated on the **unseen test query mix** to measure generalization vs overfitting. | Requires per-term cut-point metadata (explicitly counted in manifest/dictionary bytes!). |

---

## 3. Frozen Query Sampling & Unseen Query Mix

For each holdout dataset, construct two **strictly disjoint** query sets using frozen deterministic SHA-256 / seeded PRNG sampling (seeds fixed in advance: `TRAIN_SEED = 20260131`, `HOLDOUT_SEED = 20260231`):

1. **Stratified Benchmark Mix (50 queries per dataset, 10 per stratum)**:
   - **Zero-match (10 queries)**: 5 absent-bigram queries (0 posting reads) + 5 present-bigrams / zero-substring-match queries (worst-case full scan of rarest bigram!).
   - **Rare (10 queries)**: $1 \le \text{matches} \le 10$ (always scans entire rarest-bigram list because $\text{matches} < K + 1$).
   - **Medium (10 queries)**: $11 \le \text{matches} \le 200$.
   - **Frequent (10 queries)**: $201 \le \text{matches} \le 2{,}000$.
   - **Very frequent (10 queries)**: $\text{matches} > 2{,}000$.
   - Within each non-zero stratum, balance **single-token** (exact 2-char bigram, selectivity $= 1.0$) and **multi-token** ($\ge 3$-char substring, selectivity $< 1.0$, testing false-positive verification).
2. **Filtered Sub-Mix (20 queries per dataset with `filterBy`)**:
   - 10 high-selectivity filter values (rare category, $< 5\%$ of rows) + 10 low-selectivity filter values (common category, $> 20\%$ of rows), paired with medium and frequent substrings.
3. **Unseen Query Mix (50 queries, `HOLDOUT_SEED`, never used by `var-dp-train` or `per-token-oracle`)**:
   - Drawn from an independent query generator with realistic Zipfian term frequency weighting + mixed substring lengths (2–12 chars) + 20% zero-match queries + 25% filtered queries.
   - Reported **both** unweighted (per-query arithmetic mean and median/p95 across queries, preventing one massive query from hiding regressions on typical queries) **and** total-byte weighted (sum of bytes across queries, matching `benchmarks/posting-rows.mjs`).

---

## 4. Frozen Page Sizes, Continuation Models, Network Profiles, and Host Budgets

### 4.1 Page Sizes and Continuation Probabilities
- **Page sizes**: Primary $K = 20$; sensitivity check at $K = 10$ and $K = 50$ (plus unlimited `search()` with `limit = Infinity`).
- **Continuation probability $q$**: For every query, follow pagination to exhaustion and compute expected session cost under geometric page continuation $p_r = q^{r-1}$ for
  $$q \in \{0.00,\; 0.25,\; 0.50,\; 0.80,\; 0.95,\; 1.00\},$$
  where $q = 0$ is pure first-page and $q = 1$ is full traversal.

### 4.2 Local Payload vs. Controlled HTTP Experiments (Strictly Distinguished)
All reports must separate:
1. **Local Payload Measurements** (deterministic, zero network variance):
   - Direct filesystem reads via custom `createClient(search, { files })` wrapper recording exact file paths, payload byte lengths, physical read counts, sequential wave rounds, and local decode time.
   - Used for exact correctness checks, model prediction error (MAPE), byte-transfer tables, and reproducible CI comparisons.
2. **Controlled Localhost HTTP Experiments**:
   - Local HTTP/1.1 (`maxSockets = 6` per origin, matching browsers) and HTTP/2 (multiplexed, up to 32 concurrent streams) server serving the built static files with `Cache-Control: no-store` (cold-cache runs) and a separate warm-cache multi-query session pass.
   - Controlled latency and bandwidth shaping across **four frozen network profiles**:

| Profile | RTT (one-way × 2) | Downstream BW | Concurrency Model | Per-Request HTTP Header Overhead |
|---|---:|---:|---|---:|
| **N1: Broadband** | 15 ms | 50 Mbps | HTTP/2 (32 streams) | Measured actual headers |
| **N2: Edge / CDN** | 40 ms | 20 Mbps | HTTP/2 (32 streams) | Measured actual headers |
| **N3: Mobile 4G** | 80 ms | 10 Mbps | HTTP/1.1 (6 conns) & HTTP/2 | Measured actual headers |
| **N4: Constrained 3G / Long-Haul** | 200 ms | 2 Mbps | HTTP/1.1 (6 conns) | Measured actual headers |

   - Every HTTP benchmark runs **5 alternating trials** per candidate (discarding 1 warm-up trial for JIT stabilization) and reports median, p95, and p99 latency.

### 4.3 Frozen Host Budget Constraints
Evaluate every candidate rule under three host constraint regimes:
- **B1 (Tight static host)**: `maxFiles = 2,000`, `maxFile = 25 MiB`, `maxReadBytes = 64 KiB`, `range = false`.
- **B2 (Workers Assets default)**: `maxFiles = 95,000`, `maxFile = 25 MiB`, `maxReadBytes = 64 KiB`, `range = false`.
- **B3 (Object Storage / R2)**: `maxFiles = Infinity`, `maxFile = 1 GiB`, `maxReadBytes = 64 KiB`, `range = true`.

---

## 5. Frozen Correctness Invariant & Reporting Metrics

### 5.1 Non-Negotiable Correctness Check
For **every** candidate rule, dataset, query, filter, and page size:
- Concatenate all returned rows across all pages until `!page.hasMore`.
- Assert exact equality (`deepEqual`) of the returned ID sequence (including order and multiplicity) against a brute-force normalized substring scan (`normalize(title).includes(normalize(term))` + filter check).
- Assert `page.rows.length <= K`, `page.hasMore === (seen < total)`, and cursor immutability (re-calling `page(term, { limit: K, cursor })` with a previously returned cursor returns identical rows).
- Any correctness failure disqualifies the candidate immediately.

### 5.2 Required Report Metrics (Per Dataset, Per Workload, Per Budget)
1. **Model calibration / prediction error**: Median APE and MAPE of [`theory.md`](./theory.md) predicted bytes and rounds vs observed local payload bytes and rounds (separately for sequential baseline and speculative wave model).
2. **Gap to best feasible baseline**: Ratio $\text{metric}(\text{rule}) / \min_{B \in \text{feasible fixed}} \text{metric}(B)$ and ratio vs `unbatched` and `auto-current`.
3. **Transfer bytes**: First-page bytes ($q=0$), expected bytes at $q \in \{0.25, 0.5, 0.8, 0.95\}$, and full-traversal bytes ($q=1$), reported both as **unweighted per-query mean/p50/p95** and **byte-weighted total** (separating search-only bytes from startup/manifest bytes).
4. **Requests and rounds**: Physical file requests ($N_{\text{req}}$) and sequential critical-path rounds ($N_{\text{round}}$) for first page and full traversal.
5. **Latency distribution (HTTP experiments only)**: p50, p95, and p99 wall-clock latency (ms) across profiles N1–N4, cold vs warm cache.
6. **Build & distribution footprint**: Total file count (and whether `constrained` triggered), `manifest.json` bytes, dictionary + `.filters` bytes, total index bytes on disk, build wall time (median of 3 alternating builds), peak build RSS memory, and peak client JS heap / buffered rows during queries.
7. **Regressions & negative results**: Explicit table listing the worst single-query regression and worst stratum regression for every candidate rule compared against `auto-current` and `unbatched`.

---

## 6. Frozen Acceptance Thresholds and Stopping Criteria

These criteria govern the Phase 2 Decision Record (`decision-record.md`) **before** any holdout data is seen:

### 6.1 Keep `auto-current` Unchanged If:
- On the unseen holdout datasets (H1–H3) under default Workers Assets budget (B2), `auto-current` stays within **1.15×** of the best feasible fixed baseline on first-page bytes ($q=0$) AND within **1.15×** on balanced pagination ($q=0.5$) AND within **1.15×** on Edge CDN (N2) p95 latency, OR no simpler workload-free candidate meets the upgrade bar below.

### 6.2 Adopt a New Global Workload-Free Rule (e.g., `auto-fc`) If ALL Hold:
1. **Meaningful improvement**: Reduces first-page bytes ($q=0$) or balanced-session bytes ($q=0.5$) by **$\ge 15\%$** (ratio $\le 0.85$ vs `auto-current`) on at least one unseen holdout dataset, AND reduces the worst-case gap to the best feasible fixed baseline across H1–H3.
2. **Strict regression guards**: Across all unseen holdout datasets (H1–H3) and budgets (B1–B3):
   - Full-traversal bytes ($q=1$) regress by **$\le 10\%$** vs `auto-current` (and stay within host budgets);
   - Edge CDN (N2) and Mobile 4G (N3) first-page p95 latency regresses by **$\le 10\%$**;
   - `manifest.json` bytes increase by **$\le 0\text{ B}$** (no format change);
   - Build time increases by **$\le 15\%$**;
   - Zero correctness failures.

### 6.3 Justify Per-Token Sizing or Variable Boundaries (Format / Reader Change) ONLY If ALL Hold:
Because per-token sizing or variable boundaries add format/reader/maintenance complexity (Design Priority #4 in `docs/(developers)/design.md`), they must pass a **higher bar**:
1. **Material gain over the best global workload-free rule**: Beats the best global rule (including `auto-fc`) by **$\ge 20\%$** on weighted or per-query mean bytes at $q \in \{0, 0.5\}$ OR cuts file count by **$\ge 3\times$** under tight budget B1 while staying within **1.15×** of unconstrained first-page bytes.
2. **Latency & filter guard**: Does not regress N2/N3 p95 first-page latency by **$> 15\%$**, and does not regress filtered (`where`) first-page bytes by **$> 15\%$**.
3. **Metadata guard**: Additional manifest + dictionary bytes are amortized within $\le 3$ queries per client (and `manifest.json` growth $\le 5\%$).

### 6.4 Require Explicit Workload Information (e.g., `sdb optimize` / Workload Config) If:
- No workload-free rule stays within **1.35×** of the best feasible fixed baseline simultaneously across `q = 0` vs `q = 1` or across N1 vs N4 on H1–H3, AND workload-informed rules (`per-token-oracle` / `var-dp-train`) generalize to the unseen query mix with **$\ge 20\%$** gain over every workload-free rule.

### 6.5 Stopping Criteria for Research Investigation
Stop experimenting and publish the Decision Record once:
1. All candidates in Section 2 have been evaluated across H1, H2, H3, and S-Stress under B1–B3 (local payload) and N1–N4 (controlled HTTP) with 100% passing correctness checks;
2. Every theoretical prediction in `theory.md` Section 6 has been quantitatively confirmed or falsified with prediction error reported;
3. No candidate rule is iteratively tuned on H1–H3 results. Any code or default change to `src/` is deferred to a separate PR and review.
