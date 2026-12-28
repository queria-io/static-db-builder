---
description: Try several search settings, and compare how many queries find the right results and how much they read.
sidebar:
  order: 10
---

# Compare search settings

Should the search include the body text? Would another kind of search be better? `sdb benchmark` helps you decide. It runs the current settings and the ones you want to try on the same data and the same queries, and shows how many found the right results and how much they read.

It does not change `sdb.config.ts`, `sdb.generated.ts`, or the index you publish.

## Write a benchmark

Write it in `benchmarks/<name>.bench.ts`. This example compares the current settings, which search the title and the body, with settings that search only the title.

```ts
// benchmarks/articles.bench.ts
import { defineBenchmark } from "static-db-builder/config"
import { contains } from "static-db-builder/engine/parquet"
import { pagefind } from "static-db-builder/engine/pagefind"
import type { Database, Rows } from "../src/sdb.generated.ts"

export default defineBenchmark<Rows>({
  search: async (db: Database, q: string) =>
    (await db.articles.search(q, { limit: 10 })).map((hit) => hit.row.id),
  cases: [
    { query: "map", expected: ["/maps"] },
    { query: "no such word", expected: [] },
  ],
  candidates: {
    "title-only": {
      articles: { search: pagefind({ fields: ["title"], select: ["id"], language: "en" }) },
    },
  },
  pick: { require: { regressions: 0 }, minimize: "bytes" },
})
```

| Setting | Description |
|---|---|
| `search` | Takes one query, searches, and returns an array of values such as IDs. They are compared with `expected` |
| `cases` | The queries. In `expected`, write the values that must be found. `[]` means that nothing must be found. Without `expected`, the query is not judged |
| `candidates` | The settings to try. Give each a name, and write only the searches that differ from `sdb.config.ts` |
| `match` | When a query is correct. Default: `"contains"` |
| `pick` | How to choose the settings. Without it, SDB only compares |

`match` takes one of these.

| `match` | A query is correct when |
|---|---|
| `"contains"` | All values in `expected` are found. Other values may be found too |
| `"set"` | Only the values in `expected` are found, in any order |
| `"order"` | Only the values in `expected` are found, in the same order |

- When you compare different kinds of search, make `search` return the same shape for all of them. `pagefind()` returns an array of `{ row }`, and `exact()`, `prefix()`, and `contains()` return an array of rows.
- If you have many queries, write them in a JSON file, read it with `readFileSync`, and pass it to `cases`.
- In `expected`, you can write the values of BIGINT columns as numbers. Write large values that a JavaScript number cannot hold exactly as strings.
- If you keep earlier settings in `candidates`, you can compare them again after the data grows.

## Run it

```sh
npx sdb benchmark                  # everything in benchmarks/
npx sdb benchmark articles         # one benchmark
npx sdb benchmark articles --open  # open the comparison in a browser
npx sdb benchmark articles --save  # write the results to a file to commit
```

## Choose the settings

When you write `pick`, the settings that fit it are marked with `*`.

- In `minimize` or `maximize`, write the one metric to make as small or as large as possible.
- In `require`, write the conditions to keep. `"current"` is the value of the current settings. The value must be at least this for metrics where larger is better, such as `correct`, and at most this where smaller is better, such as `bytes`.

`require: { regressions: 0 }, minimize: "bytes"` in the example picks the settings that read the least among those that make no query worse. If you only require the number of correct queries, SDB can pick settings that improve one query and break another. Use `regressions` to avoid that.

| Metric | Description |
|---|---|
| `correct` | Number of correct queries |
| `first` | Number of queries whose first result is in `expected` |
| `regressions` | Number of queries that are correct with the current settings and not with the ones you try |
| `failed` | Number of queries that failed with an error |
| `bytes` | Average amount read by the first search, including any WASM it uses |
| `maxBytes` | Largest amount read by a first search |
| `nextBytes` | Average amount read by a search that follows another |
| `reads` | Average number of reads in the first search |
| `trips` | Average number of times the first search waited for an earlier read to finish |
| `files`, `size` | Number of files in the index, and their total size |

- Settings with more failed queries than now are not picked. To allow some, write `require: { failed: 3 }`.
- For settings that do not meet a condition, SDB shows the condition and the value.
- When the values are the same, the current settings win.
- The amount read is the size before compression for the network, without `manifest.json`. SDB does not measure the search time or the size of the JavaScript in your app.

## Use the chosen settings

When other settings fit better than the current ones, SDB shows what to edit in `sdb.config.ts`. It does not change the file itself.

```text
* title-only has the lowest bytes where failed <= current and regressions <= 0. To use it, edit sdb.config.ts:

indexes.articles.search
- pagefind({ fields: ["title", "body"], select: ["id"], language: "en" })
+ pagefind({ fields: ["title"], select: ["id"], language: "en" })
```

Replace the code with the `+` line, and run `npx sdb build`. If you changed the kind of search, also check the types of your app, because the shape of the results may be different. `sdb benchmark` does not run `check` from the config.

## Result files

| File | Contents | Git |
|---|---|---|
| `benchmarks/<name>.result.json` | The metrics of each candidate, and the settings picked. Written with `--save` | Commit |
| `.sdb/benchmarks/<name>.html` | A page that shows the results of each query side by side | Do not commit |

If you commit `result.json`, the next run shows which numbers and results changed since then. It also tells you when the source data, the queries, `match`, or the version of SDB changed. The file has no dates or run times, so the same data and settings give the same contents.

- The HTML contains the queries and the results as they are. If the queries are private, be careful who you share it with.
- `workload` in `result.json` is a hash that shows whether the queries or the code of `search` changed. It does not cover functions and constants outside `search`. If such a change affects the results, the hash of the results changes.
