# Shared and Dedicated File Allocation Research (Issue #134)

Research materials, unified theory, small-instance exact solver & exhaustive verifier, pre-registered evaluation plan, reproducible real-writer + controlled localhost HTTP/1.1 & HTTP/2 benchmarks, and final decision record for [issue #134](https://github.com/udus122/static-db-builder/issues/134):

> Which short posting lists deserve their own file when the file budget is fixed? How should dictionary sharding ($B_D$), shared posting sharding ($B_S$), and dedicated short-list promotion ($S$) be decided jointly while accounting for encoded dictionary inflation and HTTP/1.1 + HTTP/2 latency?

No production code (`src/`), public documentation (`docs/`), or default settings are modified in this study. Every candidate keeps `postingRows: "auto"` and candidate row order strictly unchanged.

## Key Conclusion

**Keep the current placement policy unchanged in this study.** None of the 6 candidate rules passed all pre-registered gates across the 4 corpora (`jp-addresses`, `kengdic`, `english-words`, `nga-objects`), B1/B2 budgets, and controlled HTTP/1.1 & HTTP/2 profiles. See [`decision-record.md`](./decision-record.md) for the complete local payload and HTTP tables, real DuckDB encoded-dictionary probe results, negative results, and concrete guidance for future implementation PRs.

## Contents

| File | Purpose |
|---|---|
| [`decision-record.md`](./decision-record.md) | Final decision record with full 4-corpus local payload breakdowns, real DuckDB encoded-dictionary probe telemetry, B1 tight-budget costs, controlled HTTP/1.1 & HTTP/2 latency tables, frozen gate scorecard, and next-step synthesis. |
| [`theory.md`](./theory.md) | Formal theory unifying Round-1 multi-key dictionary sharding (Stirling coupon-collector law + HTTP/1.1 6-connection waves), Round-2 bucket-aware short-list placement with encoded dictionary inflation $\Delta V_D(S)$, shared-bucket doubling vs. dedicated promotion, and 4 formal counterexamples. |
| [`solver.mjs`](./solver.mjs) | Zero-dependency ES module implementing exact Stirling PMF, Round-1 HTTP/1.1 + HTTP/2 latency & byte metrics, workload-free `planDictionaryBuckets`, exact $O(n \log n)$ bucket-aware allocator, and exhaustive $2^n$ subset & joint $(B_D, B_S, S)$ enumerators. |
| [`solver.test.mjs`](./solver.test.mjs) | Automated `node:test` verification suite (9 tests) validating every theorem, counterexample, and solver exactness against exhaustive $2^n$ enumeration. |
| [`evaluation-plan.md`](./evaluation-plan.md) | Pre-registered frozen evaluation protocol committed before downloading any unseen holdout corpus. |
| [`experiments/`](./experiments/) | Reproducible real-writer + real-reader + controlled localhost HTTP/1.1 & HTTP/2 harness (`datasets.mjs`, `writer-hook.mjs`, `http-bench.mjs`, `run-study.mjs`, `merge-results.mjs`). |
| [`results/`](./results/) | Per-corpus JSON results (`jp-addresses.json`, `kengdic.json`, `english-words.json`, `nga-objects.json`) and merged gate summary (`summary.json`). |

## Reproducing Verification & Benchmarks

### Theory & Solver Verification (Zero external dependencies, Node.js >= 22)

```sh
node --test research/shared-file-allocation/solver.test.mjs
```

### Real-Writer + Controlled HTTP Benchmarks (Requires `npm ci && npm run build`)

```sh
for ds in jp-addresses kengdic english-words nga-objects; do
  node --import ./research/shared-file-allocation/experiments/writer-hook.mjs \
    research/shared-file-allocation/experiments/run-study.mjs \
    --dataset="$ds" \
    --out="research/shared-file-allocation/results/${ds}.json"
done
node research/shared-file-allocation/experiments/merge-results.mjs \
  --in=research/shared-file-allocation/results/jp-addresses.json,research/shared-file-allocation/results/kengdic.json,research/shared-file-allocation/results/english-words.json,research/shared-file-allocation/results/nga-objects.json \
  --out=research/shared-file-allocation/results/summary.json
```
