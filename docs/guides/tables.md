---
description: Query table rows by ID, prefix, substring, filter conditions, or SQL.
sidebar:
  label: String matching, filters, SQL
  order: 2
---

# String matching, filters, and SQL

This guide covers querying tabular data—such as products, addresses, or companies—using the Parquet engine.

## Choose a search function

| Use case | Search function |
|---|---|
| Look up rows by ID or code | `exact("id")` |
| Suggest names while the user types | `prefix("title")` |
| Match substrings (at least 2 characters) | `contains("title")` |
| Combine arbitrary filters (such as a price range) or sort dynamically | [`query()`](#search-with-any-condition) |
| Aggregate counts/totals or join tables | [`sql()`](#aggregate-and-join-with-sql) |

Other guides cover specialized workloads:

- Typo-tolerant or fuzzy matching: [Fuzzy search](similar.md)
- Coordinates and polygons: [Geospatial search](places.md)
- Long-form articles and announcements: [Full-text search](articles.md)
- Embeddings and numeric vectors: [Vector search](vector.md)
- Arbitrary SQL queries on large tables: [SQL search with SQLite](sqlite.md)
- Full comparison of engines: [Engine comparison](engines.md)

Configure indexes for each table under `indexes` in `sdb.config.ts`. A single table can define as many indexes as needed. Wrapping the exported object with `defineConfig()` is optional, though helpful for type checking.

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact, prefix } from "static-db-builder/engine/parquet"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      suggest: prefix("title"),
      search: contains("title", { filterBy: "category" }),
    },
  },
}
```

```ts
await db.items.byId("001")
await db.items.suggest("Water")
await db.items.search("speaker", { where: { category: "audio" } })
```

`prefix()` and `contains()` are case-insensitive and normalize full-width and half-width characters. `contains()` requires at least 2 characters in the query string. `exact()` matches stored values verbatim.

Each index generates additional output files, so remove any indexes your app does not use. See [Search functions](../reference/search.md) for all index options.

## Autocomplete

To show title suggestions as the user types, query a `prefix()` index on each `input` event and render options into an HTML `<datalist>`. Assuming `./db.ts` exports the client returned by `createClient(search)`:

```html
<input type="search" list="titles" aria-label="Product title" />
<datalist id="titles"></datalist>
```

```ts
import { db } from "./db.ts"

const input = document.querySelector<HTMLInputElement>("input[list=titles]")
const titles = document.querySelector("#titles")

input?.addEventListener("input", async () => {
  const text = input.value
  const items = text ? await db.items.suggest(text) : []
  // Ignore stale responses if the input changed while the query was in flight
  if (input.value !== text) return
  const options = [...new Set(items.map(({ title }) => title))].slice(0, 8).map((title) => new Option(title))
  titles?.replaceChildren(...options)
})
```

## Filter

Pass a text column name to `filterBy` to enable filtering via `where` at query time. Passing an array of values matches rows matching any of them:

```ts
await db.items.search("speaker", { where: { category: "audio" } })
await db.items.search("speaker", { where: { category: ["audio", "accessories"] } })
```

Note that passing `limit` without `where` on a `filterBy` index can return results skewed toward a single category, because high-frequency terms are stored grouped by the filter column. To get an unbiased top-N list across all categories, omit `limit`, sort the rows in your app, and slice:

```ts
const rows = await db.items.search("speaker")
const first = rows.sort((a, b) => a.price - b.price).slice(0, 20)
```

To populate a filter dropdown with all distinct categories, derive a small table with [`views()`](sources.md#make-tables-with-sql) and expose it via `all()`:

```ts
source: views(csv({ items: "./items.csv" }), {
  categories: "select distinct category from items",
}),
indexes: {
  items: { search: contains("title", { filterBy: "category" }) },
  categories: { all: all() },
},
```

## Paginate substring matches

By default, SDB keeps each candidate list intact. Use `postingRows: "auto"` to choose the batch size and the size of the other index files at build time. To use 128 rows per batch, change the setting to `postingRows: 128` and run `npx sdb build`.

```ts
search: contains("title", { postingRows: "auto", order: ["id"], filterBy: "category" })
```

Choose the page size when you query. Display `page.rows` and offer a Next button only if `page.hasMore` is true.

```ts
const options = { limit: 20, where: { category: "audio" } }
let page = await db.items.search.page("speaker", options)

async function loadNext() {
  if (!page.hasMore) return
  page = await db.items.search.page("speaker", { ...options, cursor: page.nextCursor })
}
```

Each page supplies the cursor for the next one. Start over without a cursor when the text or filter changes. The total count is unknown until you reach the last page. See [how paging affects reads](../reference/search.md#substring-pagination).

## Search with any condition

Use `query()` when filter ranges or sort orders vary dynamically per request:

```ts
// sdb.config.ts
import { query } from "static-db-builder/engine/parquet"

indexes: { items: { query: query() } }
```

```ts
await db.items.query({
  where: { category: "audio", price: { lt: 5000 } },
  orderBy: { price: "asc" },
  limit: 20,
  select: ["id", "title", "price"],
})
```

The first `query()` call downloads the entire table and caches it for subsequent queries. This works well for small tables; for larger tables, `exact()` and `contains()` read far less data (or see [`sqlite()`](sqlite.md) for arbitrary SQL on large tables).

Supported `where` operators:

| Condition | Example |
|---|---|
| Equal | `category: "audio"` |
| Not equal | `category: { not: "audio" }` |
| Match any value in a list | `category: { in: ["audio", "accessories"] }` |
| Range comparison | `price: { gte: 100, lt: 500 }` (also `gt` and `lte`) |
| Substring match | `title: { contains: "water" }` |
| Prefix match | `title: { startsWith: "water" }` |
| `null` value | `note: null` |
| Non-`null` value | `note: { not: null }` |
| Logical OR | `OR: [{ category: "audio" }, { price: { lt: 500 } }]` |

Multiple keys in `where` are combined with logical AND.

For pagination, pass `offset` alongside `limit`. With 20 rows per page, page 3 is `{ limit: 20, offset: 40 }`.

See [Conditions of `query()`](../reference/search.md#conditions-of-query) for multi-column sorting, list columns, and `null` handling.

### Handling untrusted input and private columns

When constructing `where` filters from parsed JSON request bodies or nested query-string parsers, coerce scalar values with `String(value)` or `Number(value)`. Passing raw parsed objects directly allows callers to inject filter operator objects such as `{ not: null }` and alter the query logic.

Published static index files are publicly downloadable, so query-time `where` and `select` options do not hide private data. To exclude sensitive columns from the published files, configure the top-level [`select`](../reference/config.md) allowlist in `sdb.config.ts` to include only public columns.

## Aggregate and join with SQL

Use `sql()` to compute aggregates (such as counts per category) or join multiple tables. Install [Squirreling](https://github.com/hyparam/squirreling) with an exact version pin:

```sh
npm install --save-exact squirreling@0.17.17
```

Register `sql()` under `queries` in `sdb.config.ts`. Every table referenced by your SQL must also have a `query()` or `all()` index:

```ts
// sdb.config.ts
import { query, sql } from "static-db-builder/engine/parquet"

indexes: { items: { query: query() } },
queries: { sql: sql() },
```

```ts
const max = 5000
const rows = await db.sql<{ category: string; n: number }>`
  select category, count(*) as n from items where price < ${max} group by category
`
```

- Interpolate values with `${max}` (or arrays like `category in (${["audio", "accessories"]})`). Column and table names cannot be interpolated.
- The first query downloads the full contents of every table it references.
- Using `sql()` adds Squirreling to your client bundle. If you only need filtering and sorting, use `query()`.

See [Behavior of `sql()`](../reference/search.md#behavior-of-sql) for supported SQL syntax and return types.

For loading multiple tables, reshaping data at build time with DuckDB SQL (`views()`), or auto-indexing a folder with `dataFolder()`, see [Data sources and SQL views](sources.md).
