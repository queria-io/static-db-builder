---
description: Define your search queries and traffic weights so sdb optimize can find index settings with lower latency or lower storage cost.
sidebar:
  order: 15
---

# Optimizing settings

`sdb optimize` compares estimated latency and storage cost across index configurations using your real queries and traffic weights. Any candidate that changes query results is discarded, and your config file is never modified automatically.

While `sdb build` picks defaults from your dataset and host limits alone, use `sdb optimize` when tuning for specific query ratios, update frequencies, or storage pricing. To compare custom configurations or settings that may change search results, use [`sdb benchmark`](benchmark.md).

## Define a workload

Create `workloads/<name>.workload.ts` describing how your app queries the index. In this example, opening a company page by ID happens four times as often as autocomplete suggestions:

```ts
// workloads/app.workload.ts
import { defineWorkload } from "static-db-builder/config"
import type { Database } from "../src/sdb.generated.ts"

export default defineWorkload({
  operations: {
    open: {
      share: 4,
      queries: ["c000000001", "c000007001"],
      run: async (db: Database, id) => (await db.companies.byId(id)).map((row) => row.id),
    },
    suggest: {
      share: 1,
      queries: ["a1", "ff0"],
      run: async (db: Database, q) => (await db.companies.suggest(q)).map((row) => row.id),
    },
  },
  network: { latencyMs: 30 },
  pick: { minimize: "wait", require: { wait: 110 } },
})
```

Each `run` function returns an array of values (such as row IDs) so SDB can verify that every candidate returns the exact same results as your current config.

| Option | Description |
|---|---|
| `operations` | App operations to model. Define the query logic in `run`, representative inputs in `queries`, and relative traffic weight in `share` (default: `1`) |
| `pick` | Metric to optimize (`minimize`) and constraints to satisfy (`require`). Defaults to minimizing `response` |
| `usage` | Monthly operation count (`searchesPerMonth`), update count (`updatesPerMonth`), and retained versions (`versionsKept`, default: `1`) |
| `prices` | Storage pricing in any currency: per read (`read`), per file write (`write`), and per stored byte per month (`storedByte`), plus optional monthly allowances in `free` (`reads`, `writes`, `storedBytes`) |
| `network` | Network model: round-trip latency (`latencyMs`, default: `50`) and throughput (`bytesPerSecond`, default: `20_000_000`) |

To optimize for monthly storage cost instead of latency, add `usage` and `prices` (for example in USD per request or byte, using your provider's pricing table) and set `minimize: "cost"`:

```ts
  usage: { searchesPerMonth: 500_000, updatesPerMonth: 30 },
  prices: { read: 0.36e-6, write: 4.5e-6, storedByte: 0.015e-9 },
  pick: { minimize: "cost", require: { wait: 110 } },
```

- Use real production queries in `queries`; synthetic inputs can skew recommendations.
- If a single user action calls multiple searches, include all of them in one `run` function.

## Run it

```sh
npx sdb optimize          # run all files in workloads/
npx sdb optimize app      # run one workload
npx sdb optimize --save   # save results to workloads/<name>.result.json
```

```text
app

                               Wait   Slowest      Bytes   Heaviest  Round trips  Reads  Files      Size
current                     75.1 ms   78.5 ms  295.8 KiB  361.1 KiB            2   3.13  4,091  38.7 MiB
companies.byId-1024         75.5 ms   78.5 ms  302.1 KiB  361.1 KiB            2   3.13  3,067  37.1 MiB
companies.byId-4096         75.0 ms   78.5 ms  292.3 KiB  361.1 KiB            2   3.13  6,139  41.5 MiB
companies.suggest-paged *   67.4 ms   95.1 ms   26.5 KiB  100.3 KiB          2.2    3.4  4,149  38.7 MiB
companies.byId-sstable     100.4 ms  106.2 ms  320.3 KiB  361.1 KiB          2.8   3.93  2,045  37.8 MiB

* companies.suggest-paged has the lowest wait where wait <= 110, with the same results for every query.
  open: 74.6 ms -> 60.8 ms, 14.7 KiB, 2 round trips
  suggest: 77.3 ms -> 93.8 ms, 73.7 KiB, 3 round trips

To use it, edit sdb.config.ts:

indexes.companies.suggest
- prefix("name")
+ prefix("name", { layout: { fileList: "paged" } })
```

*(The actual CLI output also shows `Response` and `Compute` columns to the left of `Wait`.)*

In this 300,000-row example (`exact("id")` and `prefix("name")`), paging the `prefix` file list prevents a cold client from downloading the entire prefix file list during initialization. That speeds up `open` (`byId`) while adding one round trip to `suggest`. Because `open` runs four times as often, overall weighted wait drops from 75.1 ms to 67.4 ms.

To apply the recommendation, update `sdb.config.ts` with the `+` line and run `npx sdb build`. Because the timings shown by `sdb optimize` are estimates, verify that performance improves in your real environment before deploying to production.

Large tables take longer to optimize because SDB rebuilds the index for each candidate.

## Candidate configurations

SDB discards any candidate that changes a query result or throws an error, and only recommends a change that improves the target metric by at least 2%. Candidates that exceed host limits are listed along with the reason they were skipped.

| Candidate | Change | Benefit | Trade-off |
|---|---|---|---|
| `<file>-<count>` | Decrease or increase partition count for `exact()` and similar indexes | Fewer files or fewer bytes read per query | Higher bytes read or more index files |
| `<file>-paged` / `-whole` | Switch `prefix()` `fileList` between `"paged"` and `"whole"` | `"paged"` shrinks cold client startup; `"whole"` saves one round trip on `prefix()` | Opposite trade-off on startup size vs. `prefix()` round trips |
| `<table>.<search>-sstable` / `-parquet` | Switch `exact()` without `order` between `engine/parquet` and `engine/sstable` (on hosts supporting range reads) | `sstable` writes fewer files on updates; `parquet` saves one round trip on cold clients | Opposite trade-off on write count vs. cold latency |
| `<table>.<search>-ahead` | Enable `access.readAhead` on `inverted()` | One fewer round trip on short queries | Wasted row reads if callers only invoke `terms()` |
| `<table>.<search>-postingRows-<count>` | Try a batch size for `contains()` without `select` or `document` | Read fewer candidates for the first page | Smaller batches create more files |
| `combined` | Combine the best per-index changes | Combines independent wins | — |

For paginated searches, include a call to `search.page()` in your workload and return the row IDs. SDB tries half and twice the batch size chosen at build time or set with `postingRows`. For an unbatched filter index, the first trials use 128 and 512 rows. Later rounds start from the winning size. Apply the recommended setting and rebuild to use it.

## Metrics

Lower values are better for every metric.

| Metric | Description |
|---|---|
| `response` | Estimated total operation time (`wait` + `compute`) |
| `wait` | Estimated network wait time: round trips × `latencyMs` + bytes read ÷ `bytesPerSecond` |
| `compute` | Local query execution time measured on the machine running `sdb optimize` |
| `maxWait` | `wait` of the slowest query |
| `bytes` | Weighted average bytes read per operation |
| `maxBytes` | Largest bytes read by a single query |
| `reads` | Weighted average reads per operation |
| `trips` | Weighted average network round trips per operation |
| `files`, `size` | Index file count and total size |
| `requests` | Estimated monthly read requests (requires `usage.searchesPerMonth`) |
| `writes` | Estimated monthly file writes, counting full index rewrites per update (requires `usage.updatesPerMonth`) |
| `cost` | Estimated monthly storage cost from `requests`, `writes`, and stored size after `free` allowances (requires `prices`) |

Operation metrics (`response`, `wait`, `compute`, `bytes`, `reads`, `trips`) are weighted averages across `operations` according to each operation's `share`.

Keep in mind when interpreting results:

- Metrics model a cold client's first search (excluding `manifest.json`). Long-lived clients cache reads across subsequent queries.
- `wait` assumes uniform read latency per file, whereas some storage services have higher cold-read latency.
- `compute` varies slightly between runs; if `response` differs by only a few percent, re-run or compare with `minimize: "wait"`.
- `cost` excludes egress/data transfer fees, minimum billing tiers, and app compute costs.

## Result files

Pass `--save` to write candidate metrics and the recommendation to `workloads/<name>.result.json`. Commit this file to track how recommendations evolve as your data grows.
