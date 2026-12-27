---
description: Compare search settings with sdb benchmark.
sidebar:
  order: 10
---

# Compare search settings

`sdb benchmark` compares the current settings in `sdb.config.ts` with other settings you want to try, using the same data and the same queries. Searches run in Node.js, so no browser is needed. It does not change the published output or `sdb.generated.ts`.

## Write a benchmark

Write it in `benchmarks/<name>.bench.ts`. The source data and the current settings come from `sdb.config.ts`, so each candidate lists only the searches it changes.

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
| `search` | Runs one query and returns an array of values that identify the results, in order. Its arguments are `db` and the `query` of a case |
| `cases` | The queries. `query` can have any shape. `expected` lists the values you want back. `[]` means that nothing should be returned. Cases without `expected` are not counted as correct or incorrect |
| `match` | When a case is correct. See the next table. Default: `"contains"` |
| `candidates` | Names of the candidates and the searches they change in `sdb.config.ts`. Searches you leave out keep the current settings. A table or search name that is not in `sdb.config.ts` is an error |
| `pick` | How to choose a candidate. Without it, SDB only compares |

| `match` | A case is correct when |
|---|---|
| `"contains"` | Every value in `expected` is returned. Other values may be returned too |
| `"set"` | Exactly the values in `expected` are returned, in any order |
| `"order"` | Exactly the values in `expected` are returned, in the same order |

- Different kinds of searches return different shapes. If candidates use different kinds, make `search` return the same shape for all of them. `pagefind()` returns an array of `{ row }`, and `exact()`, `prefix()`, and `contains()` return an array of rows.
- For BIGINT columns, you can write numbers in `expected`. Write values that a JavaScript number cannot hold exactly as strings.
- If you have many queries, keep them in a JSON file, read it with `readFileSync`, and pass it to `cases`.
- If you keep earlier settings as candidates, every run measures them again on the current data.

## Run it

```sh
npx sdb benchmark                  # everything in benchmarks/
npx sdb benchmark articles         # one benchmark
npx sdb benchmark articles --open  # open the comparison in a browser
npx sdb benchmark articles --save  # write the results to a file to commit
```

## Choose a candidate

In `pick`, write one metric in either `minimize` (smaller is better) or `maximize` (larger is better). In `require`, write the conditions that must hold. `"current"` means the value of the current settings, and a number means that value. For metrics where larger is better, such as the number of correct cases, the value must be at least that much. For metrics where smaller is better, such as the bytes read, it must be at most that much.

- If you only require the number of correct cases, a candidate that improves one case and breaks another can be chosen. To allow no case to get worse, write `require: { regressions: 0 }`.
- For a candidate that fails a condition, SDB shows the condition and the value.
- A candidate with more failing queries than the current settings is never chosen. You can allow a number of failures with `require: { failed: 3 }`.
- If several candidates have the same value, the current settings win.

| Metric | Description |
|---|---|
| `correct` | Number of cases that meet the `match` condition |
| `first` | Number of cases whose first result is in `expected` |
| `regressions` | Number of cases that are correct with the current settings but not with the candidate |
| `failed` | Number of queries that threw an error, either with a new client or right after another search |
| `bytes` | Average bytes read by the first search after the client is created, including any WASM that the search loads |
| `maxBytes` | Bytes read by the first search of the query that reads the most |
| `nextBytes` | Average bytes read by the next search with the same client. Files already read are not counted |
| `reads` | Average number of files and ranges read by the first search. Reading the same one again is not counted |
| `trips` | Average number of round trips in the first search that had to wait for an earlier one |
| `files`, `size` | Number of files and total size of the index |

- The `manifest.json` read when the client is created is not included in bytes or reads.
- Bytes are measured before HTTP compression.
- The size of the JavaScript in your app and the search time are not measured.
- Averages leave out searches that threw an error.

## Use the chosen settings

When a candidate is better than the current settings, SDB shows where to edit `sdb.config.ts`, with the code before and after.

```text
* title-only has the lowest bytes where failed <= current and regressions <= 0. To use it, edit sdb.config.ts:

indexes.articles.search
- pagefind({ fields: ["title", "body"], select: ["id"], language: "en" })
+ pagefind({ fields: ["title"], select: ["id"], language: "en" })
```

After you edit the file, run `sdb build` and type-check your app. The benchmark does not run `check` from `sdb.config.ts`, so let the build confirm that the change is safe. If you change to a different kind of search, the shape of the results in your app may change too. SDB never edits the config file.

## Result files

| File | Contents | Git |
|---|---|---|
| `benchmarks/<name>.result.json` | Settings and metrics of each candidate, the chosen candidate, the version of the source data, and hashes of the queries, `search`, and the results. Overwritten with `--save` | Commit |
| `.sdb/benchmarks/<name>.html` | The comparison page, with the results of every candidate for each query | Do not commit |

- `result.json` has no dates or run times, so the same data and settings give the same file. The Git history shows how it changed.
- If there is a `result.json`, every run shows the numbers, settings, and results that changed since it was saved. It also tells you when the source data, queries, `match`, or SDB version changed.
- The HTML contains the queries and results as they are. Be careful who you share it with if the queries are private.
- `workload` is a hash of the queries and the code of `search`. It does not cover constants or functions defined outside `search`. If such a change affects the results, the hash of the results shows it.
