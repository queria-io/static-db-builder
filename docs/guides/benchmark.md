---
description: Compare candidate search configurations on the same data and queries to measure result accuracy and data read.
sidebar:
  order: 14
---

# Benchmarks

When deciding between search configurations—such as whether to index body text or switch search engines—use `sdb benchmark` to compare your current configuration against candidates on the same data and queries. It reports how many queries returned expected results and how much data each configuration reads.

`sdb benchmark` does not modify `sdb.config.ts`, `sdb.generated.ts`, or your published index.

## Write a benchmark

Create a benchmark file at `benchmarks/<name>.bench.ts`. This example compares the current full-text setup (indexing both title and body) against a candidate that indexes only titles:

```ts
// benchmarks/articles.bench.ts
import { defineBenchmark } from "static-db-builder/config"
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

| Option | Description |
|---|---|
| `search` | Runs one query and returns an array of values (such as IDs) to compare against `expected` |
| `cases` | Queries to run. Set `expected` to the values that must appear (`[]` expects no results). Queries without `expected` are measured without scoring accuracy |
| `candidates` | Named configurations to test, specifying only the indexes that differ from `sdb.config.ts` |
| `match` | Rule used to judge whether a query matches `expected`. Default: `"contains"` |
| `pick` | Optional selection rule for recommending a winner. Without it, SDB prints the comparison only |

Supported `match` modes:

| `match` | A query passes when |
|---|---|
| `"contains"` | Every value in `expected` appears in the results (extra results are allowed) |
| `"set"` | Results contain exactly the values in `expected`, in any order |
| `"order"` | Results match `expected` in the exact same order |

- When comparing different search engines, normalize the return shape inside `search`—for example, `pagefind()` returns `{ row }[]`, whereas `exact()`, `prefix()`, and `contains()` return row arrays directly.
- For large query sets, load cases from a JSON file with `readFileSync` and pass them to `cases`.
- Keeping previous configurations in `candidates` makes it easy to re-evaluate trade-offs as your dataset grows.

## Run it

```sh
npx sdb benchmark                  # run all files in benchmarks/
npx sdb benchmark articles         # run one benchmark
npx sdb benchmark articles --open  # open the side-by-side HTML report in a browser
npx sdb benchmark articles --save  # save results to commit to Git
```

## Set selection criteria

When `pick` is configured, the winning candidate is marked with `*`:

- Set `minimize` or `maximize` to the single metric to optimize.
- Set `require` to constraints that candidates must satisfy. The special value `"current"` refers to the current config's score—meaning at least `"current"` for higher-is-better metrics (like `correct`) and at most `"current"` for lower-is-better metrics (like `bytes`).

In the example above, `require: { regressions: 0 }, minimize: "bytes"` selects the candidate that reads the fewest bytes without breaking any query that currently passes. Requiring only a minimum `correct` count could still accept a candidate that fixes one query while breaking another; `regressions: 0` prevents that.

| Metric | Description |
|---|---|
| `correct` | Number of queries returning expected results |
| `first` | Number of queries whose top result is in `expected` |
| `regressions` | Number of queries that pass with the current config but fail with the candidate |
| `failed` | Number of queries that threw an error |
| `bytes` | Average bytes read on a cold search, including any WASM modules loaded |
| `maxBytes` | Largest bytes read by a single cold search |
| `nextBytes` | Average bytes read by subsequent searches on the same client |
| `reads` | Average number of reads on a cold search |
| `trips` | Average sequential round trips on a cold search |
| `files`, `size` | Number of files in the index and their total size |

- Candidates with more `failed` queries than the current config are rejected by default. To allow errors, set a threshold such as `require: { failed: 3 }`.
- Rejected candidates display the constraint they failed and their measured value.
- **Measurement scope**: Byte counts reflect uncompressed file sizes excluding `manifest.json`. `sdb benchmark` does not measure query execution time or your app's JavaScript bundle size.

## Apply the chosen settings

When a candidate outperforms the current configuration under your `pick` criteria, SDB prints the exact edit for `sdb.config.ts` without modifying the file:

```text
* title-only has the lowest bytes where failed <= current and regressions <= 0. To use it, edit sdb.config.ts:

indexes.articles.search
- pagefind({ fields: ["title", "body"], select: ["id"], language: "en" })
+ pagefind({ fields: ["title"], select: ["id"], language: "en" })
```

Update `sdb.config.ts` with the `+` line and run `npx sdb build`. If you switched search engines, run a type check on your app because the result shape may have changed. Note that `sdb benchmark` does not run `check` from `sdb.config.ts`.

## Result files

| File | Contents | Git |
|---|---|---|
| `benchmarks/<name>.result.json` | Candidate metrics and selected configuration (written with `--save`) | Commit |
| `.sdb/benchmarks/<name>.html` | Interactive report comparing query results side by side | Do not commit |

Committing `result.json` lets future runs highlight which metrics and query answers changed since the last saved baseline, as well as changes to source data, queries, `match`, or the SDB version.

Note that the HTML report embeds raw queries and results—avoid sharing it publicly if your benchmark uses private or sensitive queries.
