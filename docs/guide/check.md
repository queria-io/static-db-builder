---
description: Check expected results with check.expect, and compare answers and reads with the previous index.
sidebar:
  order: 8
---

# Check search results

After `sdb build` creates a new index, it runs `check` from your config before switching to it. If `check` fails, the build stops and the previous index stays in place. Start with `expect`. Add the comparison when you have a list of real queries and want to notice every answer that changes. You can use both together:

- `expect`: write specific searches and the results you expect
- `inputs` and `answer`: run a list of queries on the previous index and the new one, and compare the answers and the amount read

## Write expected results

In `check.expect`, write a function that runs searches and checks the results.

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

- The build stops if the function throws, returns `false`, or returns a promise that rejects. Always `await` your searches.
- `db` works like the client in your app. `pagefind()` searches also run in Node.js, so no browser is needed.
- With the generated `Database` type, the arguments and returned columns are type-checked. Run `tsc` separately for this. The type exists after the first `sdb build`.
- The queries and assertions you write here are not included in the code generated for your app.
- Only the conditions in the function are checked. SDB does not check that a browser can download or load the files.

`sdb check` runs the same function on the index you already have. It does not read the source data or build an index. It fails if the config has no `check`.

## Full example

This example uses a CSV of articles whose id, title, body, and kind are strings. Change the expected ID and the search input to match your articles.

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

To compare different search settings, see [Compare search settings](benchmark.md).

## Compare with the version in use

When the index is in [cloud storage or a folder on a server](deploy.md), write `inputs` and `answer` without `reference`. `sdb deploy` then runs the queries in `inputs` on the version in use and on the new index before the upload, and compares the answers and the amount read.

```ts
check: {
  inputs: ["checks/names.jsonl"],
  answer: (db: Database, name: string) => db.items.byName(name),
  maxChanged: 0.1, // Optional. At most 10% of the answers may change
},
```

```text
compared with 327de512-dd37 (in use), 120 queries
  answers     6 changed
  reads       2,202 -> 2,202
  bytes       60,734,118 -> 60,741,902
  round trips 372 -> 372
```

Updated data changes some answers, so a changed answer alone does not stop the deploy. `sdb deploy` uploads the new version but does not switch, and ends with an error, in these cases:

- More answers changed than `maxChanged` allows. Without `maxChanged`, any number may change
- An answer changed although the source data has the same version
- The total number of reads or bytes grew by more than `maxGrowth`, which is 5% by default
- A query with the same answer needed more round trips

The version in use then stays as it is. To see each changed answer before and after, run `sdb versions compare <id>` with the ID of the new version. If the change is right, switch with `sdb versions deploy <id>`. You do not have to build again.

- A query that throws on the new index stops the build before the upload.
- `sdb versions upload` shows the same comparison and never switches. `sdb build` and `sdb check` run the queries on the new index only.
- Nothing is compared on the first deploy, or after you change searches or columns, because the current config cannot read the earlier index. Protect these deploys with `expect`. To compare settings on the same data, use [`sdb benchmark`](benchmark.md).
- SDB compares counts and not times, because times change with the network and the machine. The counts are the same each time for the same index.
- The output of `sdb deploy` has no queries or answers. `sdb versions compare` prints them, so do not run it where others can read the log if they are private.

## Compare with an index that you choose

Use `reference` when you deploy the index with your app, or to compare with an index other than the version in use. SDB then stops the build when any answer changes. With `reference`, `inputs`, and `answer`, SDB runs the queries in `inputs` on both the previous index and the new one, and compares the answers and the amount read.

```ts
import { httpPublished } from "static-db-builder/config"
import { local } from "static-db-builder/host/local"

const check = {
  reference: httpPublished(
    new URL("https://example.org/"),
    process.env.SDB_PUBLISHED_TOKEN ?? "",
    // The published index is at https://example.org/sdb/manifest.json
    { host: local(), path: "sdb", manifest: "manifest.json", pin: { bundled: true } },
  ),
  inputs: ["checks/names.jsonl", "checks/branches.jsonl"],
  prepare: async (db) => ({ cities: await db.cities.all() }),
  answer: (db, q, { cities }) => resolve(db, cities, q),
}
```

| Setting | Description |
|---|---|
| `inputs` | JSON Lines files with one query per line, such as the JSON string `"map"` |
| `answer(db, q, prepared)` | Returns the answer to the query `q`. SDB calls it with a client for the previous index and a client for the new one |
| `prepare(db)` | Optional. Called once for each index. Its return value becomes the third argument of `answer`. Use it to load values that every query needs, such as a list of cities |
| `reference` | How to read the previous index. See below. Use `null` for the first build. Leave it out to [compare with the version in use](#compare-with-the-version-in-use) |
| `maxChanged` | Optional. The largest part of the answers that may differ from the version in use, from `0` to `1`. It cannot be used with a `reference` |
| `maxGrowth` | Optional. How much the reads and bytes may grow, as a ratio. The default is `0.05` (5%). With a `reference`, it is not used when the Parquet engine is the only engine and chooses the file layout itself; in that case, neither may grow |

`reference` takes one of these:

- `httpPublished()`, which reads the published index over HTTPS.
- A path to a folder that contains `manifest.json`. The source data must have the same version as in the new index. Use this to compare layouts of the same data.
- A function that returns the manifest and a function to read files. The type is `Published` from `static-db-builder/build`.
- `null`, which runs the queries on the new index only and compares nothing.

How the comparison works:

- For each query, SDB counts the bytes read, the number of reads, and the number of round trips that had to wait for an earlier one. The first query of each file is also checked on its own for bytes and reads.
- SDB creates a new client for each query, so nothing is cached between queries. Reads in `prepare` are not counted.
- Return the results of `prepare` instead of storing them in a module variable. If both indexes used the same values, the comparison would miss the difference.
- If `answer` uses `queries` that span tables, write `queries` in the build config too.
- When `check` is left out or `false`, the previous index is not read.

`httpPublished()` reads the manifest of the published index once over HTTPS, and then reads only the files it needs, all with the same ETag. The URL must start with `https:` and end with `/`, and the token cannot be empty. Your server must:

- Require Bearer authentication
- Return a strong ETag that is the same for every file of one release
- Return 412 when the ETag in `If-Match` is different
- Return 204 with the same ETag for a file that does not exist
- Return 206 for requests with a `Range` header

If a request fails, the build stops.

## Use both

If `check` has both `expect` and a comparison, `expect` runs with a separate client. With a `reference`, it runs after the comparison passes. Otherwise, it runs before the comparison with the version in use. Reads in `expect` are not counted.

```ts
check: {
  inputs: ["queries.jsonl"],
  async answer(db: Database, q: unknown) {
    assert.ok(typeof q === "string")
    return db.articles.search(q, { limit: 3 })
  },
  async expect(db: Database) {
    assert.equal((await db.articles.byId("/maps")).length, 1)
  },
}
```
