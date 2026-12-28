---
description: Test the search results in every build, and stop the build when they are not what you expect.
sidebar:
  order: 8
---

# Testing search results

When you change the config or the data, the results of a search can change, and so can their order. This guide shows how to test the results in every build. Write the tests in `check` in the config. When a test fails, the build stops and the previous index stays in place.

There are two kinds of test. `expect` is enough to start with.

- `expect`: write examples of a search and the results it must return
- `compare`: run many queries on the previous index too, and find the results that changed

## Write expected results

In `check.expect`, write a function that searches and checks the results.

```ts
// sdb.config.ts
import assert from "node:assert/strict"
import type { Database, Rows } from "./src/sdb.generated.ts"

export default defineConfig<Rows>({
  source, indexes,
  check: {
    async expect(db: Database) {
      const hits = await db.items.search("speaker")
      assert.equal(hits[0].id, 1)
      assert.equal((await db.items.byId(2))[0].title, "Waterproof case")
    },
  },
})
```

The build stops when the function throws an error or returns `false`. Always put `await` before a search.

- `db` works like the client in your app.
- The first `sdb build` creates the type `Database`. Run `tsc` to find type errors.
- What you write here is not included in the code of your app.
- Only the search results are checked. SDB does not check that a browser can read the files.

`sdb check` runs the same checks on the index you already have, without building it again.

### Example for articles

This example uses a CSV of articles with the text columns id, title, body, and kind.

```ts
import assert from "node:assert/strict";
import { defineConfig } from "static-db-builder/config";
import { csv } from "static-db-builder/source/csv";
import { exact } from "static-db-builder/engine/parquet";
import { pagefind } from "static-db-builder/engine/pagefind";
import type { Database, Rows } from "./src/sdb.generated.ts";

export default defineConfig<Rows>({
  source: csv("./articles.csv"),
  indexes: {
    articles: {
      byId: exact("id"),
      search: pagefind({
        fields: ["title", "body"],
        select: ["id", "title"],
        filterBy: ["kind"],
        language: "en",
      }),
    },
  },
  check: {
    async expect(db: Database) {
      const hits = await db.articles.search("static database", { limit: 1 });
      assert.deepEqual(hits.map(hit => hit.row.id), ["/blog/static-databases"]);
      const [article] = await db.articles.byId(hits[0].row.id);
      assert.equal(article.title, hits[0].row.title);
    },
  },
});
```

## Compare with the version in use

When the index is in [cloud storage or a folder on a server](deploy.md), you can compare with the published index. In `check.compare`, write a file of queries, and a function that returns the results of a query.

```ts
check: {
  compare: {
    inputs: ["checks/names.jsonl"],
    answer: (db: Database, name: string) => db.items.byName(name),
    maxChanged: 0.1, // Optional. At most 10% of the answers may change
  },
},
```

The file has one query per line, written as JSON, such as `"map"`.

Before the upload, `sdb deploy` runs every query on both the version in use and the new index, and prints the differences.

```text
compared with 327de512-dd37 (in use), 120 queries
  answers     6 changed
  reads       2,202 -> 2,202
  bytes       60,734,118 -> 60,741,902
  round trips 372 -> 372
```

In this example, the results of 6 of the 120 queries changed. `reads` is the number of reads, `bytes` is the amount read, and `round trips` is the number of times a search waited for the network. Times are not compared, because they depend on the environment.

Updated data changes some results, so a change alone does not stop the deploy. In the following cases, `sdb deploy` only uploads the new version. It does not switch to it, and ends with an error.

- More results changed than `maxChanged` allows. Without `maxChanged`, any number may change
- A result changed although the source data has the same version
- The total number of reads or bytes grew by more than 5%. You can change this with `maxGrowth`
- A query with the same result waited for the network more times

When it did not switch, run `sdb versions compare <id>` with the ID of the new version. It prints each changed result, before and after. If the changes are right, switch with `sdb versions deploy <id>`.

- If a query fails on the new index, the deploy stops before the upload.
- Nothing is compared on the first deploy, or after you change searches or columns, because the current config cannot read the previous index. Use `expect` to check these deploys.
- `sdb versions compare` prints the queries and the results. If they are private, do not run it where others can read the log. `sdb deploy` prints only the counts.
- `sdb versions upload` prints the same comparison. `sdb build` and `sdb check` run the queries on the new index and only check that none of them fails.

To compare settings on the same data, use [`sdb benchmark`](benchmark.md).

## Compare with an index that you choose

If you publish the index together with your app, write the index to compare with in `reference`. The build then stops when any result changes.

```ts
import { httpPublished } from "static-db-builder/config"
import { local } from "static-db-builder/host/local"

const check = {
  compare: {
    reference: httpPublished(
      new URL("https://example.org/"),
      process.env.SDB_PUBLISHED_TOKEN ?? "",
      // The published index is at https://example.org/sdb/manifest.json
      { host: local(), path: "sdb", manifest: "manifest.json", pin: { bundled: true } },
    ),
    inputs: ["checks/names.jsonl", "checks/branches.jsonl"],
    prepare: async (db) => ({ cities: await db.cities.all() }),
    answer: (db, q, { cities }) => resolve(db, cities, q),
  },
}
```

`reference` takes one of these.

| `reference` | The index to compare with |
|---|---|
| `httpPublished()` | The published index, read over HTTPS |
| The path of a folder with `manifest.json` | An index on your machine. Its source data must have the same version |
| A function | Returns the manifest and a function that reads files. The type is `Published` from `static-db-builder/build` |
| `false` | None. The queries only run. Use it for the first build |

The other settings of `compare` are:

| Setting | Description |
|---|---|
| `inputs` | JSON Lines files with one query per line |
| `answer(db, q, prepared)` | Returns the result of the query `q`. It is called once for the previous index and once for the new one |
| `prepare(db)` | Optional. Reads values that every query needs, such as a list of cities. The value it returns becomes the third argument of `answer` |
| `maxChanged` | Optional. The part of the results that may change, from `0` to `1`. It cannot be used with `reference` |
| `maxGrowth` | Optional. How much the number of reads and the amount read may grow. Default: `0.05` (5%) |

- Return the values that `prepare` reads. Do not keep them in a variable, because both indexes would then use the same values and the comparison would miss the differences.
- If `answer` calls a search that uses several tables, also write that search in `queries` in the config.
- Each query uses a new client, so data read by an earlier query is not reused. What `prepare` reads is not counted.
- `maxGrowth` is not used when you set `reference`, all searches use `engine/parquet`, and you do not set how the files are split. The build then stops on any growth.

### What the server of the published index must do

The URL you pass to `httpPublished()` must start with `https:` and end with `/`. The second argument is a token and cannot be empty. The server must:

- Require Bearer authentication
- Return a strong ETag that is the same for every file of one release
- Return 412 when the ETag in `If-Match` is different
- Return 204 with the same ETag for a file that does not exist
- Return 206 for requests with a `Range` header

If a file cannot be read, the build stops.

## Use both

You can write `expect` and `compare` in the same `check`. What `expect` reads is not counted in the comparison.

```ts
check: {
  async expect(db: Database) {
    assert.equal((await db.articles.byId("/maps")).length, 1)
  },
  compare: {
    inputs: ["queries.jsonl"],
    async answer(db: Database, q: unknown) {
      assert.ok(typeof q === "string")
      return db.articles.search(q, { limit: 3 })
    },
  },
}
```
