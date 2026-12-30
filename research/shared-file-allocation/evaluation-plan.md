# Frozen Evaluation Plan: Shared and Dedicated File Placement Under Fixed Budgets (Issue #134)

**Status**: FROZEN prior to downloading or evaluating any unseen holdout corpus (`kengdic`, `english-words`, `nga-objects`). Only repository metadata (commit SHAs, file sizes, and data dictionaries) were inspected to verify availability and schema.

No production code (`src/`), public documentation (`docs/`), or default settings are changed in this study. Every candidate rule keeps `postingRows: "auto"` and candidate row order strictly unchanged.

---

## 1. Research Questions

1. **Separated sharding vs. single-rule sharding**: Does separating multi-key dictionary sharding ($B_D$, governed by Theorem 1 + HTTP/1.1 connection limits) from single-key shared posting sharding ($B_S$, governed by $V_S / H_S$) eliminate the small-alphabet regressions of `SIZING.md` (#137) while retaining its large CJK gains?
2. **Short-list dedicated promotion with encoded dictionary guard**: Once shared buckets ($B_S$) and dictionary shards ($B_D$) are sized properly, does promoting heavy short lists ($df \le \text{postingRows}$) into dedicated files still improve real end-to-end bytes and HTTP/1.1 + HTTP/2 latency after accounting for actual DuckDB-measured compressed `.terms` inflation?
3. **Fixed-budget baselines (Issue #134 mandate)**: At equal extra file slots ($K = 512$), how do fixed row thresholds (`df > 32`), document-frequency ranking (`df-budget`), and bucket-aware allocation (`bucket-aware-budget`) compare against the current writer (`auto-baseline`) and separated sharding?
4. **Cost of enforcing a file budget**: How do all candidate rules degrade under a tight static-host file cap (`B1: maxFiles = 2,000`) compared to the default Workers Assets budget (`B2: maxFiles = 95,000`)?

---

## 2. Frozen Datasets (All Commit-Pinned, Non-LFS)

| ID | Role | Source & Exact Pinned Commit | Rows | Indexed Column / Filter | Regime Tested |
|---|---|---|---:|---|---|
| `jp-addresses` | **Mandated Benchmark** (requested by #134; previously seen in #135/#137) | `geolonia/japanese-addresses` @ `384a5b52472363416275ac6c3e30a678b6b1252d` (`data/latest.csv`) | 20,000 | Full Japanese address (`pref + city + town`), `filterBy: pref` | High-cardinality CJK addresses (~18k+ bigrams), short lists dominate |
| `kengdic` | **Unseen Holdout U1** (never seen in #131–#137) | `garfieldnate/kengdic` @ `793de2369c9a98b944154eb4695d26854d2de59b` (`kengdic.tsv`) | 20,000 | Korean `surface` + English `gloss`, no filter | High-cardinality Hangul + bilingual dictionary, mixed list lengths |
| `english-words` | **Unseen Holdout U2** (never seen in #131–#137) | `dwyl/english-words` @ `20f5cc9b3f0ccc8ce45d814c532b7c2031bba31c` (`words_alpha.txt`) | 20,000 | Lowercase English words (26-letter alphabet, $\le 676$ bigrams) | Extreme small-alphabet regime testing `SIZING.md` dictionary over-splitting & HTTP/1.1 queuing |
| `nga-objects` | **Unseen Holdout U3** (never seen in #131–#137) | `NationalGalleryOfArt/opendata` @ `d9ec21b4df30a1a0bfbcba79bef8556493507694` (`data/objects.csv`) | 20,000 | Wide 10-column artwork catalog (`title` indexed, `filterBy: classification`) | Wide Parquet rows + filter directory + HTTP/1.1 queuing |

All datasets are sampled deterministically via seeded PRNG (`SAMPLE_SEED = 20260134`), preserving source ID order (`order: ["id"]`).

---

## 3. Frozen Query Suites

For every corpus, generate two disjoint unseen query mixes from the corpus titles (plus zero-match queries), using fixed deterministic seed `QUERY_SEED = 20260234` and page size $K = 20$:
- **`typing` (150 queries)**: Short substrings of 2–4 characters (1–3 distinct bigrams), matching autocomplete / incremental typing traffic, plus 10 zero-match queries.
- **`lookup` (150 queries)**: Longer substrings of 6–12 characters (5–10 distinct bigrams), matching full word/phrase lookup traffic and stressing Round-1 multi-key dictionary fan-out and HTTP/1.1 6-connection pooling, plus 10 zero-match queries.
- **`filtered` (30 queries, on `jp-addresses` and `nga-objects`)**: Substring + `where` filter queries exercising `.filters` and filtered pruning.

---

## 4. Frozen Candidate Rules (All Use Real SDB Writer & Reader, `postingRows: "auto"`)

All rules run via an in-memory Node module hook (`--import` / `registerHooks` on `dist/plugins/engine/parquet/planner/write.js`) with **zero modifications to `src/`**, writing real Parquet V2+Zstd files read by the real `createClient`:

1. **`auto-baseline`**: Current SDB writer unchanged (`postingRows: "auto"`).
2. **`fixed-thresh-32`**: Current shared buckets ($B_D, B_S$), promoting short lists with $df > 32$ (`own = 32`).
3. **`df-budget`**: Current shared buckets ($B_D, B_S$), spending $K = 512$ extra dedicated slots on the largest short lists by `df`.
4. **`bucket-aware-budget`**: Current shared buckets ($B_D, B_S$), spending equal $K = 512$ extra dedicated slots using the exact bucket-aware weighted allocator (`solver.mjs`, $w_i = d_i$).
5. **`sizing-excess1`**: PR #137's "Excess 1" rule ($B_S = V_S / H_S$, $B_D = V_D / H_D$, `own = H_S / r_S`, doubling excess when files exceed host slots).
6. **`shared-only-unified`**: Separated sizing with **NO short-list promotion** (`own = batch`, $\Delta V_D = 0$): sizes $B_S = V_S / H_S$ for shared postings (and `.filters`), and sizes $B_D$ via `planDictionaryBuckets` (Theorem 1 multi-key + HTTP/1.1-aware rule).
7. **`unified-joint`**: Separated sizing (`planDictionaryBuckets` for $B_D$, $V_S / H_S$ for $B_S$) **plus encoded-dictionary-guarded short-list promotion**: probes the candidate `own = H_S / r_S` short-list promotion directly on DuckDB's `.terms` table to measure the real compressed $\Delta V_D(S)$, and enables promotion **only if** modeled posting savings strictly exceed $\bar{q}_D(B_D) \cdot \Delta V_D(S)$!

---

## 5. Frozen Host Budgets & Controlled HTTP Profiles

### Host Budgets
- **`B2` (Default Workers Assets)**: `maxFiles = 95,000`, `maxFile = 25 MiB`, `maxReadBytes = 64 KiB`, `range = false`.
- **`B1` (Tight Static Host)**: `maxFiles = 2,000`, `maxFile = 25 MiB`, `maxReadBytes = 64 KiB`, `range = false` (evaluated for `auto-baseline`, `sizing-excess1`, `shared-only-unified`, `unified-joint`, and `bucket-aware-budget`).

### Controlled Localhost HTTP Profiles (Real Localhost HTTP/1.1 & HTTP/2 Server)
Evaluated on 20 stratified queries per mix (40 queries total per corpus, 4 alternating trials with 1 warm-up discarded) for `auto-baseline`, `bucket-aware-budget`, `sizing-excess1`, `shared-only-unified`, and `unified-joint`:

| Profile | RTT | Downstream BW | Protocol / Concurrency |
|---|---:|---:|---|
| `N1-broadband` | 15 ms | 50 Mbps | HTTP/2 (32 streams) |
| `N2-edge-cdn` | 40 ms | 20 Mbps | HTTP/2 (32 streams) |
| `N3-mobile4g-h1` | 80 ms | 10 Mbps | HTTP/1.1 (6 sockets) |
| `N3-mobile4g-h2` | 80 ms | 10 Mbps | HTTP/2 (32 streams) |
| `N4-3g-h1` | 200 ms | 2 Mbps | HTTP/1.1 (6 sockets) |

*(Header accounting transparency: HTTP/1.1 records uncompressed `res.rawHeaders` + status line; HTTP/2 reports payload bytes separately from uncompressed header estimates — post-HPACK wire compression is not measured.)*

---

## 6. Frozen Correctness Invariant & Acceptance Gates

### Non-Negotiable Correctness Gate
Every single query across every rule, budget, and mix must return the **100% exact ID sequence in exact `order: ["id"]`** against a brute-force scan through the last page (`!hasMore`). Any mismatch disqualifies the rule.

### Required Breakdown Metrics
Every rule reports separately:
- Component bytes: `manifest`, `dictionary` (`/terms/`), `postings` (`/rare/` excluding `/filters/`), `filters` (`/filters/`).
- First-page bytes (`K=20`), full-traversal bytes (all pages), physical GET requests, sequential rounds.
- Page-level regressions: worst single-query cumulative page byte ratio vs `auto-baseline` and % of queries >10% worse.
- Controlled HTTP cold p50 / p95 / p99 latency across `N1`–`N4` (separately for `typing` and `lookup`).
- Footprint: total files, on-disk index bytes, manifest bytes, build wall time, and encoded `.terms` delta $\Delta V_D$.

### Frozen Decision Gates (Decided Before Seeing Holdout Data)
Recommend a candidate rule over `auto-baseline` for a future implementation PR **only if ALL hold**:
1. **Substantial byte savings**: Mean first-page bytes $\le 0.90\times$ `auto-baseline` on **both** `typing` and `lookup` in at least **2 of 3 unseen holdouts** (`kengdic`, `english-words`, `nga-objects`), AND $\le 1.00\times$ across all 4 corpora (including `jp-addresses`).
2. **No full-scan regression**: Full-traversal bytes $\le 1.00\times$ `auto-baseline` on all 4 corpora.
3. **Real HTTP/1.1 & HTTP/2 latency guard**: Controlled cold p95 latency $\le 1.05\times$ `auto-baseline` across `N2`, `N3-H1`, and `N3-H2` on **both** `typing` and `lookup` in **all 4 corpora**.
4. **Footprint & budget safety**: Total files $\le 20{,}000$ under B2, total index size $\le 2.5\times$ `auto-baseline`, build time $\le 2.0\times$ `auto-baseline`, and graceful adaptation under B1 (`maxFiles = 2,000`) with zero shared-bucket collapse (first-page bytes $\le 1.10\times$ `auto-baseline` under B1).
5. **Single-query safety (reported separately)**: Explicitly flag whether any query regresses $> 10\%$ on any page and report the exact worst-case ratio and affected percentage.
