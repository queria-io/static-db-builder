---
description: Describe how often your app searches and updates, and sdb optimize looks for faster or cheaper settings.
sidebar:
  order: 11
---

# Find better settings for your workload

`sdb optimize` looks for settings that are faster or cheaper and return the same results. It builds the index with several settings, measures them, and suggests the best one. It does not change the config file itself.

For most sites, the settings that `sdb build` chooses are enough. Use `sdb optimize` when you have many searches or updates and want to reduce waiting time or cost. `sdb build` looks only at the data and where you put the index to decide how to split the files. `sdb optimize` also uses how often you search, how often you update, and the prices.

To compare settings you write yourself, or settings that change the results, use [`sdb benchmark`](benchmark.md).

## Write a workload

In `workloads/<name>.workload.ts`, write how your app searches. In this example, for every four times the app opens a company page by ID, it suggests names once.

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
  usage: { searchesPerMonth: 500_000, updatesPerMonth: 30 },
  prices: { read: 0.36e-6, write: 4.5e-6, storedByte: 0.015e-9 },
  pick: { minimize: "cost", require: { wait: 110 } },
})
```

| Setting | Description |
|---|---|
| `operations` | What the app does. Write the searches in `run`, real queries in `queries`, and how often it happens compared with the others in `share`. `run` returns an array of values such as IDs. Default of `share`: 1 |
| `usage` | The number of operations in a month (`searchesPerMonth`) and of updates (`updatesPerMonth`). `versionsKept` is the number of versions you keep. Default: 1 |
| `prices` | The prices of the storage: one read (`read`), writing one file (`write`), and storing one byte for a month (`storedByte`), in any currency. In `free`, write what is free each month, as `reads`, `writes`, and `storedBytes` |
| `pick` | The metric to make small (`minimize`) and the conditions to keep (`require`). By default, it makes the time (`response`) small |
| `network` | The speed of the network: the time of one round trip (`latencyMs`) and the amount sent in one second (`bytesPerSecond`). Default: 50 and 20,000,000 |

- In `queries`, write queries that users really enter. With other queries, the suggestion may not fit.
- When one operation calls several searches, write them all in `run`.
- Look up the prices of the service you use. SDB does not include them.

## Run it

```sh
npx sdb optimize          # everything in workloads/
npx sdb optimize app      # one workload
npx sdb optimize --save   # write the results to workloads/<name>.result.json
```

```text
app

                               Wait   Slowest      Bytes   Heaviest  Round trips  Reads  Files      Size
current                     75.1 ms   78.5 ms  295.8 KiB  361.1 KiB            2   3.13  4,091  38.7 MiB
companies.byId-1024         75.5 ms   78.5 ms  302.1 KiB  361.1 KiB            2   3.13  3,067  37.1 MiB
companies.byId-4096         75.0 ms   78.5 ms  292.3 KiB  361.1 KiB            2   3.13  6,139  41.5 MiB
companies.suggest-paged *   67.4 ms   95.1 ms   26.5 KiB  100.3 KiB          2.2    3.4  4,149  38.7 MiB
companies.byId-sstable     100.4 ms  106.2 ms  320.3 KiB  361.1 KiB          2.8   3.93  2,045  37.8 MiB

* companies.suggest-paged has the lowest wait, with the same results for every query.
  open: 74.6 ms -> 60.8 ms, 14.7 KiB, 2 round trips
  suggest: 77.3 ms -> 93.8 ms, 73.7 KiB, 3 round trips

To use it, edit sdb.config.ts:

indexes.companies.suggest
- prefix("name")
+ prefix("name", { layout: { fileList: "paged" } })
```

This is a table of 300,000 rows with `exact("id")` and `prefix("name")`. The row with `*` is the suggested settings.

With these settings, opening a page by ID gets faster and suggesting names gets slower. Opening by ID happens four times as often, so the overall wait goes from 75.1 ms to 67.4 ms.

To use the suggestion, replace the code with the `+` line and run `npx sdb build`. The waiting times that `sdb optimize` shows are estimates, so first check that it is also faster in your real environment.

A large table takes a long time, because SDB builds the whole index for each of the settings it tries.

## What it tries

SDB drops settings that return any different result, or that fail with an error.

| Name | What changes | Better | Worse |
|---|---|---|---|
| `<file>-<count>` | Split the files of `exact()` and similar searches into fewer | Fewer files | Each search reads more |
| `<file>-<count>` | Split them into more | Each search reads less | More files |
| `<file>-paged` | Split the list of files that `prefix()` uses | A new client reads less | `prefix()` takes one more round trip |
| `<file>-whole` | Put a split list back in one file | `prefix()` takes one round trip less | A new client reads more |
| `<table>_<search>-sstable` | Change `exact()` of `engine/parquet` to `engine/sstable` | An update writes fewer files | A new client takes one more round trip |
| `<table>_<search>-parquet` | Change `exact()` of `engine/sstable` to `engine/parquet` | A new client takes one round trip less | An update writes more files |
| `<table>_<search>-ahead` | Add `access.readAhead` to `inverted()` | Searches with short input take one round trip less | If only `terms()` is called, rows are read for nothing |
| `combined` | Put together the best change of each search | | |

- SDB also tries more changes on top of the best settings, up to three rounds.
- It suggests only settings that improve the metric by at least 2%.
- The number of files it splits into stays between half and four times the number `sdb build` chose.
- `-sstable` is tried for searches without `order`, when the index is in a place that can serve part of a file.
- Settings that exceed the limits of the place are shown with the reason they could not be built.

## Metrics

Smaller is better for every metric.

| Metric | Description |
|---|---|
| `response` | Estimated time of one operation: `wait` plus `compute` |
| `wait` | Estimated time spent waiting for the network: round trips × `latencyMs` + amount read ÷ `bytesPerSecond` |
| `compute` | Time the search code ran. Measured three times on the machine that runs `sdb optimize`, using the shortest |
| `maxWait` | `wait` of the slowest query |
| `bytes` | Amount read in one operation |
| `maxBytes` | Amount read by the query that reads the most |
| `reads` | Number of reads in one operation |
| `trips` | Number of network round trips in one operation |
| `files`, `size` | Number of files in the index, and their total size |
| `requests` | Number of reads in a month. Needs `usage.searchesPerMonth` |
| `writes` | Number of files written in a month. Every update writes all files. Needs `usage.updatesPerMonth` |
| `cost` | Estimated cost of a month: `requests`, `writes`, and the stored size, minus the free amounts, multiplied by the prices. Needs `prices` |

`response`, `wait`, `compute`, `bytes`, `reads`, and `trips` are the average of each operation, multiplied by its part of the total `share` and added up.

Keep these points in mind when you read the numbers.

- They are for the first search of a new client, without reading `manifest.json`. An app that keeps using one client reads less from the second search on.
- `wait` assumes that every read takes the same time. With some services, the first read of a file takes longer.
- `compute` changes a little with each run. When `response` differs by only a few percent, run it again, or compare with `minimize: "wait"`.
- `cost` does not include data transfer, minimum charges, or the cost of the app.
- The real output also has the columns Response and Compute to the left of Wait.

## Result files

With `--save`, SDB writes the metrics of each of the settings and the one it picked to `workloads/<name>.result.json`. Commit it to see in Git how the suggestion changes as the data grows. The file has no dates, `response`, or `compute`, so the same data and settings give the same contents.
