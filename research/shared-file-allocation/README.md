# Shared and Dedicated File Allocation Research (Issue #134)

Research materials, unified theory, small-instance exact solver & exhaustive verifier, pre-registered evaluation plan, and reproducible real-writer + HTTP/1.1 & HTTP/2 experiments for [issue #134](https://github.com/udus122/static-db-builder/issues/134):

> Which short posting lists deserve their own file when the file budget is fixed? How should dictionary sharding ($B_D$), shared posting sharding ($B_S$), and dedicated short-list promotion ($S$) be decided jointly while accounting for encoded dictionary inflation and HTTP/1.1 + HTTP/2 latency?

No production code (`src/`), public documentation (`docs/`), or default settings are modified in this study. Every candidate keeps `postingRows: "auto"` and candidate row order unchanged.

## Contents

| File | Purpose |
|---|---|
| [`theory.md`](./theory.md) | Formal theory unifying Round-1 multi-key dictionary sharding (Stirling coupon-collector law + HTTP/1.1 6-connection waves), Round-2 bucket-aware short-list placement with encoded dictionary inflation $\Delta V_D(S)$, shared-bucket doubling vs. dedicated promotion, and 4 formal counterexamples. |
| [`solver.mjs`](./solver.mjs) | Zero-dependency ES module implementing exact Stirling PMF, Round-1 HTTP/1.1 + HTTP/2 latency & byte metrics, workload-free `planDictionaryBuckets`, exact $O(n \log n)$ bucket-aware allocator, and exhaustive $2^n$ subset & joint $(B_D, B_S, S)$ enumerators. |
| [`solver.test.mjs`](./solver.test.mjs) | Automated `node:test` verification suite (9 tests) validating every theorem, counterexample, and solver exactness against exhaustive $2^n$ enumeration. |
| [`evaluation-plan.md`](./evaluation-plan.md) | Pre-registered frozen evaluation protocol committed before downloading any unseen holdout corpus. |

## Reproducing Theory & Solver Verification

Requires Node.js >= 22 (zero external dependencies):

```sh
node --test research/shared-file-allocation/solver.test.mjs
```
