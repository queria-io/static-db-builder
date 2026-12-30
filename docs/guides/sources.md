---
description: Load multiple tables, transform source data with DuckDB SQL views, or auto-index a folder of CSV and Parquet files.
sidebar:
  label: Data sources and SQL views
  order: 9
---

# Data sources and SQL views

This guide covers configuring multiple tables, reshaping data at build time with DuckDB SQL, and auto-indexing every file in a folder.

## Use several tables

Map each source file to a table name and define indexes per table:

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { all, exact } from "static-db-builder/engine/parquet"

export default {
  source: csv({ items: "./items.csv", shops: "./shops.csv" }),
  indexes: {
    items: { byId: exact("id") },
    shops: { byId: exact("id"), all: all() },
  },
}
```

- To load every CSV and Parquet file in a directory automatically, use `folder("./data")` from `static-db-builder/source/folder` (`items.csv` becomes table `items`).
- To read tables published with [FDL](https://fdl.queria.io), use `fdl(url)` from `static-db-builder/source/fdl`. See [Read FDL tables](../reference/config.md#read-fdl-tables).

## Make tables with SQL

Transform source data at build time using DuckDB SQL via `views()`. Common uses include:

- Building a composite key from multiple columns
- Pre-joining tables before indexing
- Filtering out unneeded rows
- Converting unsupported column types (such as structs) into text

This example pre-joins `prices` and `items` so the app can look up a price by product ID and region:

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

- Define each derived table as a single `SELECT` statement.
- CSV columns are read as text in SQL; cast numeric columns explicitly (for example, `price::integer`).
- Naming a view the same as an input table replaces that table.
- View SQL executes only during the build, never in the client.

## Search every file in a folder

To expose every CSV and Parquet file in a `data` folder without configuring indexes per table, add the `dataFolder()` preset to `plugins`. The example below deploys the built indexes to Amazon S3:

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

After running `npx sdb deploy`, you can query `data/items.csv` with `db.items.query({ where: { category: "audio" } })`. See [Deployment and rollback](deploy.md) for bucket setup.

- Every table receives a `query()` index by default. Because `query()` downloads the full table, the build fails if any file exceeds 10 MiB.
- Override large tables by defining specific indexes under `indexes`. Here, `items` gets only `byId`, while all other files keep `query()`:

```ts
export default defineConfig({
  plugins: [dataFolder()],
  indexes: { items: { byId: exact("id") } },
})
```

- Omitting `select` publishes every row and column. If a table contains private columns, list only the public columns in the top-level `select` allowlist.
- To scan a different directory, pass its path: `dataFolder("./tables")`.
- If you configure `source` explicitly, `dataFolder()` does not read the `data` folder; define `indexes` explicitly as well.

To build your own config preset, see [Plugin development](../reference/plugins.md#config-plugins).
