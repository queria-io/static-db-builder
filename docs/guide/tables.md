---
description: Find rows by ID, by the start or part of a name, or by any condition.
sidebar:
  order: 2
---

# Search a table

This guide shows how to find rows in tables such as products, addresses, or companies. You write the searches in `indexes` in `sdb.config.ts`, grouped by table name.

## Choose a search

| To do this | Write this |
|---|---|
| Get a row by ID or code | `exact("id")` |
| Suggest candidates while the user types | `prefix("title")` |
| Search by part of a name | `contains("title")` |
| Combine conditions and sort | `query()` |
| Aggregate or join tables | `sql()` |
| Find names that are written slightly differently | `inverted("title")`. See [Find similar strings](similar.md) |
| Find the areas that contain a point | `covers("geometry")`. See [Search by location](places.md) |
| Find articles by relevance | `pagefind({ … })`. See [Search articles](articles.md) |

A table can have any number of searches. SDB creates separate files for each one, so adding a search makes the index larger. The settings of each function are in [Search functions](../reference/search.md). For vectors, arrays, tiles, and SQL on large tables, see [Choose an engine](engines.md).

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

`contains` and `prefix` ignore case and character width. To compare the text as it is, set [`normalize: []`](../reference/search.md#common-settings). `exact` finds only the value as it is written in the data, because it is meant for IDs and codes.

## Filter

You can pass values for the columns in `filterBy` as `where` when you search. With several values, as in `where: { category: ["audio", "accessories"] }`, rows that match any of them are returned. Files for common terms are split by the value of `filterBy`, so adding `where` reduces the amount read.

When a common term is split this way, a search without `where` returns the rows of one category after another. With `limit`, all the results can then be from one category. To show a mix, leave out `limit`, sort the rows, and take the first ones. The search reads the same files either way.

```ts
const rows = await db.items.search("speaker")
const first = rows.sort((a, b) => a.price - b.price).slice(0, 20)
```

To fill a menu with the categories, make a table of them with [`views()`](#make-tables-with-sql) and read it with `all()`.

```ts
source: views(csv({ items: "./items.csv" }), {
  categories: "select distinct category from items",
}),
indexes: {
  items: { search: contains("title", { filterBy: "category" }) },
  categories: { all: all() },
},
```

## Search with any condition

With `query()`, you choose the filter, order, number of rows, and columns when you call it.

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

The first call reads every row of the table, and later calls reuse those rows. For a table with many rows that you look up by a fixed column such as `id`, `exact` reads less.

| Condition | How to write it |
|---|---|
| Equal, or empty | `category: "audio"`, `note: null` |
| Not equal, or not empty | `{ not: "audio" }`, `{ not: null }` |
| One of several values | `{ in: ["audio", "accessories"] }` |
| Greater or less | `{ gte: 100, lt: 500 }` (`lt`, `lte`, `gt`, `gte`) |
| Text | `{ contains: "water" }`, `{ startsWith: "water" }`. Case and character width are ignored |
| Text, compared as it is | `{ contains: "Speaker", normalize: [] }` |
| List that contains a value | `{ has: "audio" }`, `{ hasSome: ["audio", "video"] }`, `{ hasEvery: ["audio", "video"] }` |
| A condition, or empty | `{ gte: 100, orNull: true }` |
| Any of several conditions | `OR: [{ category: "audio" }, { price: { lt: 500 } }]` |

- Conditions listed together must all match. Empty values match only `null` conditions, and never `{ not: null }` or any other condition.
- `orderBy` puts empty values last in both ascending and descending order. To sort by several columns, write `[{ category: "asc" }, { price: "desc" }]`. Without `orderBy`, rows come back in the `order` of the config.
- `offset` skips that many rows before `limit` is applied, as in `{ limit: 20, offset: 40 }` for the third page. Without `limit`, every matching row is returned.
- A condition whose value is `undefined` is an error. To leave out a condition, leave its column out of `where`.
- Columns that hold a list of values take `has`, `hasSome`, `hasEvery`, `null`, and `{ not: null }`. They cannot be used for sorting.
- `orNull: true` keeps the rows where the column is empty. Use it when an empty value means "no limit" or "unknown". For example, `{ max_age: { gte: 30, orNull: true } }` also returns rows without a maximum age.
- Convert values from forms and requests, for example with `String(value)`. An object such as `{ not: null }` in user input would work as a condition.
- Anyone who can download the index files can read the rows excluded by `where` and the columns excluded by `select` in a call. Keep private data out with `select` in the config, or remove it from the source data.

## Aggregate and join with SQL

With `sql()` in `queries`, you can use SQL on the tables that have `query()` or `all()`. It runs on [Squirreling](https://github.com/hyparam/squirreling), which you install as well.

```sh
npm install --save-exact squirreling@0.17.17
```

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

- Embedded values such as `${max}` are passed as values, not joined into the SQL text. For several values, write `category in (${["audio", "accessories"]})`. You cannot embed column or table names.
- SDB reads every row of the tables in the query before running it. It adds about 56 KB (gzip) to your app. When the conditions are known in advance, use `query()`.
- The result type is not derived from the SQL. Write `db.sql<Type>` when you need it.
- The supported syntax is in the Squirreling README. Empty values sort last, as in `query()`. Counts and integer sums are returned as `number`, so sums above 2^53 lose precision.
- In a column that mixes characters above U+FFFF, such as emoji, with characters from U+E000 to U+FFFF, such as full-width letters, text sorts differently from `query()` and DuckDB.

## Use several tables

Write the searches for each table. Different tables can use the same search names.

```ts
source: csv({ items: "./items.csv", shops: "./shops.csv" }),
indexes: {
  items: { byId: exact("id") },
  shops: { byId: exact("id"), all: all() },
}
```

To read every CSV and Parquet file in a folder, use `folder("./data")` from `static-db-builder/source/folder`. `items.csv` becomes the table `items`.

To use FDL tables, set `source` to `fdl(url)` from `static-db-builder/source/fdl`, and add the schema if the tables are not in `main`, as in `fdl(url, { schema: "sales" })`. The names in `indexes` are the table names in the catalog. Install the reader with `npm install -D @queria-io/fdl`. It reads datasets published with FDL 2. Datasets published with FDL 0.x (`fdl-cli` on PyPI) cannot be read.

## Make tables with SQL

When the source data does not have the table you want to search, wrap the source in `views()` and write the table in DuckDB SQL. The SQL runs only at build time. Use it to look up rows by two columns at once, join tables in advance, keep only some rows, or turn columns that SDB does not support, such as structs, into text.

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"
import { all, exact } from "static-db-builder/engine/parquet"

export default {
  source: views(csv({ prices: "./prices.csv", items: "./items.csv" }), {
    item_prices: `
      select item || '/' || area as key, title, price::integer as price
      from prices join items on items.id = prices.item`,
  }),
  indexes: { item_prices: { byKey: exact("key") }, items: { all: all() } },
}
```

```ts
await db.item_prices.byKey("001/east")
```

- Each entry is one `SELECT`. It can read any table of the source. Write only the table name. For `fdl()`, the schema is the one in its `schema` option.
- An entry can have the same name as a table it reads. It then replaces that table in `indexes`.
- Tables without an entry can be used in `indexes` as they are.
- Columns of a CSV are text in the SQL, so convert them there, as in `price::integer`.

## Search every file in a folder

Put CSV or Parquet files in a `data` folder and add `dataFolder()` to `plugins` to build an index that can search all of them. Write where to put the index in `host`. This example uses Amazon S3.

```ts
// sdb.config.ts
import { defineConfig } from "static-db-builder/config"
import { s3 } from "static-db-builder/host/s3"
import { dataFolder } from "static-db-builder/preset/data-folder"

export default defineConfig({
  plugins: [dataFolder()],
  host: s3({ region: "ap-northeast-1", bucket: "my-data" }),
})
```

After `npx sdb deploy`, you can search `data/items.csv` with `db.items.query({ where: { category: "audio" } })`. [Deploy and switch versions](deploy.md) explains how to prepare the bucket and how to use Google Cloud Storage or Cloudflare R2.

`dataFolder()` fills in these settings when you leave them out:

| Setting | Value |
|---|---|
| `source` | `folder("data")`: every CSV and Parquet file directly in the `data` folder. File names become table names |
| `indexes` | [`query()`](#search-with-any-condition) on every table |

- To use another folder, write `dataFolder("./tables")`.
- Every row and column of the tables in the folder is uploaded. If some columns must stay private, list the public ones in `select`.
- `query()` reads the whole table on the first call, so the build stops when a file is larger than 10 MiB. Write the searches for that table in `indexes` to build it.
- Your own settings win. `indexes` is replaced table by table. In this config, `items` has only `byId`, and the other tables have `query()`.

```ts
export default defineConfig({
  plugins: [dataFolder()],
  indexes: { items: { byId: exact("id") } },
})
```

- If you set `source`, the `data` folder is not read. Write `indexes` too.

You can also write your own plugins for `plugins`. See [Writing plugins](../reference/plugins.md#config-plugins).
