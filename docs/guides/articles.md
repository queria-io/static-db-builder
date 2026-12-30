---
description: Full-text search over articles and announcements ranked by relevance, including Japanese spelling variants.
sidebar:
  order: 3
---

# Full-text search

This guide shows how to index and search long-form text—such as blog posts and announcements—ranked by relevance. It uses `pagefind()`, powered by [Pagefind](https://pagefind.app/).

## Build the index

Install Pagefind and add a `pagefind()` index to `sdb.config.ts`:

```sh
npm install -D pagefind@1.6.0
```

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/parquet"
import { pagefind } from "static-db-builder/engine/pagefind"

indexes: {
  articles: {
    byId: exact("id"),
    search: pagefind({
      fields: ["title", "body"], // columns to index for full-text search
      filterBy: ["kind"],        // columns available in where filters
      select: ["id", "title"],   // columns returned in search hits
      language: "en",
    }),
  },
}
```

Published indexes are publicly downloadable. To keep a column private, remove it from the source data or omit it from the top-level [`select`](../reference/config.md) allowlist in `sdb.config.ts`. Leaving a column out of `pagefind()`'s `select` only omits it from full-text hits—it still appears in other indexes such as `byId`.

| Option | Description |
|---|---|
| `fields` | Text columns to index. Must not contain `null` values |
| `select` | Columns included in each hit's `row` |
| `filterBy` | Columns you can filter on with `where` at query time |
| `language` | Content language. For Japanese, use `"ja"` or [`japanese()`](#match-japanese-spelling-variants) |
| `ranking` | Optional relevance tuning: `termFrequency`, `termSimilarity`, `pageLength`, and `termSaturation` (for example, `{ pageLength: 0.5 }`). See the [Pagefind ranking docs](https://pagefind.app/docs/ranking/) |

## Query from your app

```ts
const db = await createClient(search)
const detach = db.articles.search.attach(document.querySelector('input[type="search"]')!)
// Run after user input
const hits = await db.articles.search("map", { limit: 10, where: { kind: "article" } })
const [article] = await db.articles.byId(hits[0].row.id)
// Clean up listeners when the component unmounts
```

`hits` is ordered from most to least relevant, with `hit.row` containing the columns listed in `select`. When `where` is passed, `limit` applies after filtering.

Both warming helpers are optional:
- Pass your search input to `attach()` to initialize Pagefind as soon as the user focuses the input, reducing first-query latency. Call the returned `detach()` function when the component unmounts or when leaving the page.
- If you already know likely query terms, call `db.articles.search.preload(q)` ahead of time.

Because the browser executes the Pagefind runtime script bundled alongside the index, host the index on an origin you control. When hosting on a different domain from the page—or when supplying a custom `files` loader—pass [`baseURL`](../reference/client.md#options) to `createClient()`.

## Match Japanese spelling variants

To match Japanese spelling variants such as `取り扱い` and `取扱い`, use `japanese()` instead of `"ja"`:

```sh
npm install -D kuromojin
```

```ts
import { japanese } from "static-db-builder/engine/pagefind/japanese"

search: pagefind({
  fields: ["title", "body"],
  select: ["id", "title"],
  language: japanese({
    aliases: { "Queria": ["クエリア"] }, // optional
  }),
})
```

| Text in article | Matched by query |
|---|---|
| `ＡＰＩ` | `API`, `api` |
| `取り扱い` | `取扱い`, `とりあつかい` |
| `サーバー` | `さーばー` |
| `Queria` (via `aliases`) | `クエリア`, `くえりあ` |

`aliases` maps a term appearing in your articles to alternative queries that should match it:

- Mapping is one-way: in the example above, searching for `Queria` does not match an article that only contains `クエリア`.
- Aliases match whole terms, not substrings (an alias for `京都` does not affect `東京都`).
- Variants such as `子供`/`子ども` or inflections like `読んだ`/`読む` are not expanded automatically—add them to `aliases` as needed.

Kanji readings are also indexed, so `こうかい` matches both `公開` and `後悔`. Disable reading expansion with `japanese({ readings: false })`.

Variant expansion happens at build time, so your app ships without a Japanese dictionary, though the built index is larger than with `"ja"`. When switching between `"ja"` and `japanese()`, deploy the index and app together because their query normalization differs.

## Test and benchmark results

Define expected hits in `check` in `sdb.config.ts` to verify full-text queries automatically on every build—no browser required. See [Testing search results](check.md).

To evaluate changes to indexed columns or `ranking` parameters, use [`sdb benchmark`](benchmark.md).

## Notes

- **Japanese rule updates**: If an SDB release updates Japanese normalization rules, `sdb build` fails to alert you that results may change. Run `npx sdb build --update` to accept the new rules.
- **Comparison after engine changes**: Changing the Pagefind version, `language`, or SDB version can make the new index incompatible with [comparing against the previous index](check.md#compare-with-an-index-that-you-choose). Temporarily set `check.compare.reference: false` for that build.
- **Page `<html lang>`**: On pages querying a space-delimited language index (such as English), avoid setting `<html lang>` to Japanese, Chinese, or Thai, or hyphenated tokens like `foo-bar` may fail to match.
- **Programmatic schema**: When [declaring columns in code](../reference/internals.md#declare-columns-in-code), use `pagefind(articles, { fields: [articles.title], … })` from `static-db-builder/engine/pagefind/client` and attach inputs with `db.articles.attach(input)`.
