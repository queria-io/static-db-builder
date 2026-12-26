---
description: Describe what your app does with the index, and let sdb optimize measure other settings and suggest the best ones.
sidebar:
  order: 10
---

# Find better settings for your workload

`sdb optimize` takes a description of what your app does with the index, measures other settings that return the same results, and suggests the ones with the best numbers. It never edits `sdb.config.ts`, the published index, or `sdb.generated.ts`.

`sdb build` splits files by rules that look at the data and the host. The rules do not know how often each search runs, how often you upload a new version, or what the host charges. `sdb optimize` uses these numbers to choose between settings when the rules alone cannot tell which one is better.

[`sdb benchmark`](benchmark.md) compares candidates that you write, and they may return different results. `sdb optimize` creates the candidates itself and accepts only those whose results are the same for every query.

## Write a workload

Write it in `workloads/<name>.workload.ts`.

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
| `operations` | What the app does, by name. `run` takes `db` and one query, and returns an array of values that identify the results, in order. `queries` lists the queries to run. `share` says how often the app does this compared with the other operations. Default: 1 |
| `usage` | `searchesPerMonth` is the number of operations in a month. `updatesPerMonth` is how often you upload a new version. `versionsKept` is the number of versions that stay on the host. Default: 1 |
| `network` | `latencyMs` is the time of one round trip, and `bytesPerSecond` the transfer speed. Default: 50 and 20,000,000 |
| `prices` | What the host charges for one request (`read`), one file written (`write`), and one byte stored for a month (`storedByte`), in any currency. `free` holds the amounts in a month that cost nothing: `reads`, `writes`, and `storedBytes` |
| `pick` | The metric to make as small as possible (`minimize`), and the limits that must hold (`require`). `"current"` means the value of the current settings. Default: `{ minimize: "response" }` |

- One operation may call several searches. Write them all in `run`.
- Use real queries where you can. The numbers describe these queries, so queries that differ from what users send give suggestions that do not fit.
- Look up the prices of your host and enter them. SDB does not include price lists.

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

This example is a table of 300,000 rows with `exact("id")` and `prefix("name")`, where four of five operations open a row by ID. With the current settings, every new client reads the list of files of the prefix search, also when it only opens a row. Splitting that list into pages makes opening a row faster and a prefix search slower, and the shares decide which matters more.

After you edit `sdb.config.ts`, run `sdb build`. The build runs `check` from the config, which `sdb optimize` does not.

## What it tries

Each engine offers settings that should keep the results. SDB builds every one from the same rows, runs every query, and drops a candidate if any result differs from the current settings or any query fails.

| Candidate | Offered when | Pros and cons |
|---|---|---|
| `<file>-<count>` | A file is split by key hash, as for `exact()` | Half the partitions mean fewer files and larger reads. Twice the partitions mean the opposite. The count stays between half and four times the count that the rules chose |
| `<file>-paged` | The file list of a `prefix()` search is in one file | A new client reads less. A prefix search takes one more round trip |
| `<file>-whole` | The file list of a `prefix()` search is split into pages | A prefix search takes one round trip less. A new client reads more |
| `<table>_<search>-sstable` | The search is `exact()` of `engine/parquet` without `order`, and the host can serve byte ranges | One file instead of thousands, so an update writes few files. A new client takes one more round trip |
| `<table>_<search>-parquet` | The search is `exact()` of `engine/sstable` | The opposite of the row above |
| `<table>_<search>-ahead` | The search is `inverted()` without `access.readAhead` | A search of a short text takes one round trip less. A call of `terms()` that no search follows reads rows for nothing |
| `combined` | Changes to two or more searches each improve the metric | The best change of each search, built together |

- The best candidate becomes the starting point of the next round, up to three rounds. This finds, for example, a quarter of the partitions after half of them was an improvement.
- A candidate must improve the metric in `minimize` by at least 2%. Smaller improvements are ignored, to avoid adding settings that you have to maintain.
- Every candidate is a whole build. For large tables, expect the run to take as long as that many builds. SDB prints the name of the candidate it is building, and its numbers when it has measured it.
- A candidate that does not fit the limits of the host is shown as not built, with the reason.

## Metrics

Smaller is better for every metric. Numbers weighted by share are the mean of each operation over its queries, multiplied by the share of the operation.

| Metric | Description |
|---|---|
| `response` | `wait` plus `compute`: the estimated time of an operation, weighted by share. The default metric to minimize |
| `compute` | Time the search code ran on the machine that runs `sdb optimize`, with the files on its disk, weighted by share. Each query runs three times and the shortest run counts |
| `wait` | Estimated time an operation waits for the host, weighted by share. For one query it is round trips × `latencyMs` + bytes ÷ `bytesPerSecond` |
| `maxWait` | Estimated wait of the slowest query |
| `bytes` | Bytes an operation reads, weighted by share |
| `maxBytes` | Bytes read by the query that reads the most |
| `trips` | Round trips that had to wait for an earlier one, plus one, weighted by share |
| `reads` | Files and ranges an operation reads, weighted by share |
| `files`, `size` | Number of files and total size of the index |
| `requests` | Reads in a month: `searchesPerMonth` × `reads`. Needs `usage.searchesPerMonth` |
| `writes` | Files written in a month: `updatesPerMonth` × `files`, because every version has its own folder. Needs `usage.updatesPerMonth` |
| `cost` | `requests`, `writes`, and `size` × `versionsKept`, each minus its free amount and multiplied by its price. Needs `prices` |

- Bytes, reads, and round trips are measured as in `sdb benchmark`: for the first search of a new client, without the `manifest.json` read when the client is created. This fits an app that creates a client for each request, such as a Worker. An app that keeps one client reads less from the second search on.
- `compute` is measured, so it differs a little from run to run and from machine to machine. It shows which settings make the search code work more, such as decompressing more rows, and not the time on your host. When two candidates differ by a few percent in `response`, run again or minimize `wait`.
- The first table of the output has a Response and a Compute column before Wait. The example above leaves them out.
- `wait` is an estimate from two numbers. It leaves out the time to decompress and filter, which is in `compute`, and it uses one latency for every read. On some hosts the first read of a file is much slower than later ones. Measure the suggested settings on your host before you rely on the difference.
- `cost` is an estimate. It leaves out egress fees, minimum charges, and the cost of the app itself.

## Result files

`workloads/<name>.result.json`, written with `--save`, holds the metrics and the changes of every candidate, the chosen one, the version of the source data, and hashes of the workload and the results. It has no dates, no run times, and neither `response` nor `compute`, so the same data and settings give the same file. Commit it to see in Git how the suggestion changes as the data grows.
