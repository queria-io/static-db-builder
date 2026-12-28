---
description: Find rows of a table by ID, by the start or part of a name, or by conditions such as a price range.
sidebar:
  label: String matching, filters, SQL
  order: 1
---

# String matching, filters, and SQL

This guide shows how to find rows in a table, such as a list of products, addresses, or companies.

## Choose the kind of search

| To do this | Write this |
|---|---|
| Get one row by ID or code | `exact("id")` |
| Suggest names while the user types | `prefix("title")` |
| Search by part of a name | `contains("title")` |
| Combine conditions such as a price range, or sort | [`query()`](#search-with-any-condition) |
| Count, total, or join tables | [`sql()`](#aggregate-and-join-with-sql) |

Other pages explain these searches:

- Names that are written slightly differently: [Fuzzy search](similar.md)
- Latitude and longitude: [Geospatial search](places.md)
- Long text such as articles: [Full-text search](articles.md)
- Vectors such as embeddings: [Vector search](vector.md)
- Any condition on a large table: [SQL search with SQLite](sqlite.md)
- Everything else: [Engine comparison](engines.md)

Write the searches for each table in `indexes` in `sdb.config.ts`. A table can have any number of them.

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

`prefix` and `contains` treat upper and lower case as the same, and full-width and half-width characters too. `exact` finds only the same value as in the data.

Each search adds files, so remove the ones you do not use. [Search functions](../reference/search.md) lists the settings of each search.

## Autocomplete

To suggest titles while the user types, search with `prefix()` each time the text changes. In HTML, `<datalist>` shows the suggestions.

```html
<input type="search" list="titles" aria-label="Title" />
<datalist id="titles"></datalist>
```

```ts
import { db } from "./db.ts"

const input = document.querySelector<HTMLInputElement>("input[list=titles]")
const titles = document.querySelector("#titles")

input?.addEventListener("input", async () => {
  const text = input.value
  const items = text ? await db.items.suggest(text) : []
  // Drop the result when the text has changed during the search
  if (input.value !== text) return
  const options = [...new Set(items.map(({ title }) => title))].slice(0, 8).map((title) => new Option(title))
  titles?.replaceChildren(...options)
})
```

`db.ts` exports the client that `createClient(search)` returns.

## Filter

Write the column to filter by in `filterBy`. It must be one text column. When you search, give its value in `where`. With several values, you get the rows that match any of them.

```ts
await db.items.search("speaker", { where: { category: "audio" } })
await db.items.search("speaker", { where: { category: ["audio", "accessories"] } })
```

If you use `limit` without `where`, all the results can be from one category. This happens because, for common text, the search returns the rows of one category after another. To get a mix, search without `limit`, sort the rows, and take the first ones.

```ts
const rows = await db.items.search("speaker")
const first = rows.sort((a, b) => a.price - b.price).slice(0, 20)
```

This reads the same files as a search with `limit`.

To show a list of the categories, make a table of them with [`views()`](#make-tables-with-sql), and read all its rows with `all()`.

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

Use `query()` when the price range or the order changes with each search.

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

The first call of `query()` reads the whole table. Later calls use the same data. This suits small tables. On a large table, `exact` and `contains` read less.

You can write these conditions in `where`.

| Condition | How to write it |
|---|---|
| Equal | `category: "audio"` |
| Not equal | `category: { not: "audio" }` |
| One of several values | `category: { in: ["audio", "accessories"] }` |
| At least, less than | `price: { gte: 100, lt: 500 }` (also `gt` for more than, and `lte` for at most) |
| Contains text | `title: { contains: "water" }` |
| Starts with text | `title: { startsWith: "water" }` |
| Empty | `note: null` |
| Not empty | `note: { not: null }` |
| Any of several conditions | `OR: [{ category: "audio" }, { price: { lt: 500 } }]` |

With several conditions, you get the rows that match all of them.

To show the second page and later, give the number of rows to skip in `offset`. With 20 rows on a page, the third page is `{ limit: 20, offset: 40 }`.

[Conditions of `query()`](../reference/search.md#conditions-of-query) explains how to sort by several columns, search columns that hold lists, and handle empty values.

### Input from users

Convert values from a form or a URL with `String(value)` or `Number(value)` before you pass them. Otherwise, a user can send an object such as `{ not: null }` and change the condition.

`where` and `select` do not hide data. The files you publish also hold the rows and columns that a search leaves out. Remove private columns with [`select`](../reference/config.md) in the config.

## Aggregate and join with SQL

Use `sql()` to count the rows of each category, or to join tables. Also install [Squirreling](https://github.com/hyparam/squirreling), the package that runs the SQL.

```sh
npm install --save-exact squirreling@0.17.17
```

Write `sql()` in `queries`. The tables that you use in the SQL need `query()` or `all()`.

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

- Embed variables as `${max}`. For several values, write `category in (${["audio", "accessories"]})`. You cannot embed column or table names.
- The first query reads the whole of each table it uses.
- Your app grows by about 56 KB after compression. If you only filter and sort, use `query()`.

[Behavior of `sql()`](../reference/search.md#behavior-of-sql) covers the syntax you can use and the types of the values.

## Use several tables

Name a table for each file, and write the searches for each table.

```ts
source: csv({ items: "./items.csv", shops: "./shops.csv" }),
indexes: {
  items: { byId: exact("id") },
  shops: { byId: exact("id"), all: all() },
}
```

- To read every CSV and Parquet file in a folder, use `folder("./data")` from `static-db-builder/source/folder`. `items.csv` becomes the table `items`.
- To use tables published with [FDL](https://fdl.queria.io), use `fdl(url)` from `static-db-builder/source/fdl`. See [Configuration](../reference/config.md#read-fdl-tables).

## Make tables with SQL

You can change the shape of the data before the build. Write DuckDB SQL in `views()`. Use it to:

- Search by two columns together.
- Join two tables in advance.
- Use only some of the rows.
- Turn columns that SDB does not support, such as structs, into text.

This example lets you look up a price by product and area.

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

- Each table is one `SELECT`.
- In the SQL, the columns of a CSV are text. Convert the ones you use as numbers, as in `price::integer`.
- A table with the same name as a table of the source replaces it.

The SQL runs only during the build.

## Search every file in a folder

You can make every CSV and Parquet file in a `data` folder searchable without writing searches for each table. Add `dataFolder()` to `plugins`. This example puts the index in Amazon S3.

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

After `npx sdb deploy`, you can search `data/items.csv` with `db.items.query({ where: { category: "audio" } })`. [Deployment and rollback](deploy.md) explains how to prepare the bucket.

- Every table gets `query()`. It reads the whole table, so the build stops when a file is larger than 10 MiB.
- For a large file, write other searches in `indexes`. In this example, `items` has only `byId`, and the other tables have `query()`.

```ts
export default defineConfig({
  plugins: [dataFolder()],
  indexes: { items: { byId: exact("id") } },
})
```

- Every row and column is published. If some columns must stay private, list the public ones in `select`.
- To use another folder, write `dataFolder("./tables")`.
- If you write `source` yourself, the `data` folder is not read. Write `indexes` too.

To write a plugin like this one, see [Plugin development](../reference/plugins.md#config-plugins).
