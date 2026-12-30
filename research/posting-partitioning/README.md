# Inverted-List Partitioning Research (Issue #131)

Research materials, formal models, verification scripts, reproducible holdout benchmarks, and the final decision record for [issue #131](https://github.com/udus122/static-db-builder/issues/131):

> How should a static file host partition inverted lists for paginated substring search? Under what assumptions can one batch size per index compete with per-token sizes or variable boundaries?

This directory lives outside `docs/` and the published npm package so research notes and scripts do not affect the public documentation site or runtime bundle. No product code (`src/`), public documentation (`docs/`), or default settings were changed.

## Key Conclusion

**Keep `postingRows: "auto"` unchanged as SDB's default.** See [`decision-record.md`](./decision-record.md) for the complete local payload and controlled HTTP/1.1 + HTTP/2 empirical evidence, pre-registered acceptance evaluation, negative results, and recommended follow-up directions.

## Contents

| File | Purpose |
|---|---|
| [`decision-record.md`](./decision-record.md) | Final decision record covering local payload results, controlled HTTP/1.1 & HTTP/2 benchmarks, pre-registered acceptance checks, regressions/negative results, and when to keep, override, or extend `postingRows: "auto"`. |
| [`theory.md`](./theory.md) | Literature review (PEF, Optimal VByte, external memory, HTTP/columnar reads), single-list baseline derivation, sufficiency counterexamples, minimax bounds, SDB system extensions, and oracle/DP/file-budget coupling analysis. |
| [`evaluation-plan.md`](./evaluation-plan.md) | Frozen pre-registered evaluation protocol (holdout datasets, candidate rules, query sampling, network profiles, host budgets, metrics, acceptance thresholds, and stopping criteria) finalized before evaluating any holdout data. |
| [`model.mjs`](./model.mjs) | Zero-dependency ES module implementing exact sequential and speculative cost models, SDB pagination simulator, exact small-instance enumerative oracle, 1D additive DP, 2D wave-indexed DP, and global file-budget DP/Lagrangian solvers. |
| [`verify.test.mjs`](./verify.test.mjs) | Automated `node:test` verification suite (13 tests) checking every formula, edge case, counterexample, and oracle-vs-DP identity cited in `theory.md`. |
| [`analyze.mjs`](./analyze.mjs) | Reproducible script that prints all numerical tables and counterexamples cited in `theory.md`. |
| [`experiments/`](./experiments/) | Reproducible Phase 2 harness: pinned holdout/stress dataset preparation (`datasets.mjs`), real Parquet V2+Zstd prototype index (`prototype-index.mjs`), controlled localhost HTTP/1.1 & HTTP/2 benchmark (`http-bench.mjs`), runner (`run-phase2.mjs`), and report aggregator (`merge-results.mjs`). |
| [`results/summary.json`](./results/summary.json) | Machine-readable aggregated Phase 2 results across all holdout (`h1-optd`, `h2-jp`, `h3-tate`) and stress (`stress-front`, `stress-back`, `stress-skew`) datasets, budgets (`B1`–`B3`), and HTTP profiles (`N1`–`N4`). |
| [`results/raw-audit.json`](./results/raw-audit.json) | Compact per-query audit summary extracted from the full Phase 2 raw dumps (prototype worst-query regressions, peak buffered rows, stratified totals, and `unbatched + filterBy` ordering checks). |

## Reproducing Verification & Benchmarks

### Phase 1 (Zero external dependencies, Node.js >= 22)

```sh
node --test research/posting-partitioning/verify.test.mjs
node research/posting-partitioning/analyze.mjs
```

### Phase 2 (Requires built repo with `npm ci && npm run build` and outbound HTTPS for pinned datasets)

```sh
node research/posting-partitioning/experiments/run-phase2.mjs --dataset=stress --out=research/posting-partitioning/results/stress.json
node research/posting-partitioning/experiments/run-phase2.mjs --dataset=h1-optd --out=research/posting-partitioning/results/h1-optd.json
node research/posting-partitioning/experiments/run-phase2.mjs --dataset=h2-jp --out=research/posting-partitioning/results/h2-jp.json
node research/posting-partitioning/experiments/run-phase2.mjs --dataset=h3-tate --out=research/posting-partitioning/results/h3-tate.json
node research/posting-partitioning/experiments/merge-results.mjs \
  --in=research/posting-partitioning/results/h1-optd.json,research/posting-partitioning/results/h2-jp.json,research/posting-partitioning/results/h3-tate.json,research/posting-partitioning/results/stress.json \
  --out=research/posting-partitioning/results/summary.json
```

## Status

- **Phase 1 (Complete)**: Theoretical model, exact small-instance oracle & DP solvers, automated verification tests (13/13 passing), and frozen evaluation plan.
- **Phase 2 (Complete)**: Reproducible local payload + controlled localhost HTTP/1.1 & HTTP/2 experiments on pinned holdout datasets (H1–H3) and stress suites, model calibration, and final Decision Record. Any implementation or default change in `src/` belongs in a separate PR.
