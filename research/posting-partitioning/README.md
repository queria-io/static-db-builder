# Inverted-List Partitioning Research (Issue #131)

Research materials, formal models, verification scripts, and pre-registered evaluation protocols for [issue #131](https://github.com/udus122/static-db-builder/issues/131):

> How should a static file host partition inverted lists for paginated substring search? Under what assumptions can one batch size per index compete with per-token sizes or variable boundaries?

This directory lives outside `docs/` and the published npm package so research notes and scripts do not affect the public documentation site or runtime bundle.

## Contents

| File | Purpose |
|---|---|
| [`theory.md`](./theory.md) | Literature review (PEF, Optimal VByte, external memory, HTTP/columnar reads), single-list baseline derivation, sufficiency counterexamples, minimax bounds, SDB system extensions, and oracle/DP/file-budget coupling analysis. |
| [`evaluation-plan.md`](./evaluation-plan.md) | Frozen pre-registered evaluation protocol (holdout datasets, candidate rules, query sampling, network profiles, host budgets, metrics, acceptance thresholds, and stopping criteria) finalized before evaluating any holdout data. |
| [`model.mjs`](./model.mjs) | Zero-dependency ES module implementing exact sequential and speculative cost models, SDB pagination simulator, exact small-instance enumerative oracle, 1D additive DP, 2D wave-indexed DP, and global file-budget DP/Lagrangian solvers. |
| [`verify.test.mjs`](./verify.test.mjs) | Automated `node:test` verification suite checking every formula, edge case, counterexample, and oracle-vs-DP identity cited in `theory.md`. |
| [`analyze.mjs`](./analyze.mjs) | Reproducible script that prints all numerical tables and counterexamples cited in `theory.md`. |

## Reproducing Phase 1 Verification

Requires Node.js >= 22 (zero external npm dependencies):

```sh
node --test research/posting-partitioning/verify.test.mjs
node research/posting-partitioning/analyze.mjs
```

## Status

- **Phase 1 (Complete)**: Theoretical model, exact small-instance oracle & DP solvers, automated verification tests, and frozen evaluation plan.
- **Phase 2 (Next, pending review of frozen plan)**: Build and run reproducible local payload + controlled HTTP experiments on unseen holdout datasets (H1–H3 + S-Stress), verify model prediction error, and publish the Decision Record. Any implementation or default change in `src/` will follow in a separate PR.
