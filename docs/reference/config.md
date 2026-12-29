---
description: Settings in sdb.config.ts, column name completion, column types, and output locations.
sidebar:
  order: 1
---

# Configuration

These are the settings you write in `export default` of `sdb.config.ts`. `source` and `indexes` are required, and you can leave out the others. `sdb build` stops with an error if you write a setting that does not exist.

| Setting | Description | Default |
|---|---|---|
| `source` | Source data. See [Source data](#source-data) | Required, unless a plugin sets it |
| `indexes` | Searches for each table. See [Search functions](search.md) | Required, unless a plugin sets it |
| `queries` | Searches that use several tables, such as `sql()` | None |
| `select` | Columns to put in the index, for each table | All columns |
| `host` | Where to put the index. See [Hosts](hosts.md) | `local("./public/sdb")` |
| `output` | TypeScript file that `sdb build` creates and your app imports | `./src/sdb.generated.ts` |
| `manifest` | Name of the file that lists the index. The app reads it first | `"manifest.json"` |
| `limits` | `maxReadBytes`: the most bytes that one search reads. Raise it for tables with large rows, such as rows with a document or a geometry. `buildMemoryBytes`: the most memory that DuckDB uses in the build. Raise it when the build stops because it runs out of memory | `{ maxReadBytes: 65536, buildMemoryBytes: 2147483648 }` |
| `check` | Checks to run before the new index replaces the previous one. See [Testing search results](../guides/check.md). `false` is the same as leaving it out | None |
| `plugins` | Plugins that decide other settings for you, such as [`dataFolder()`](../guides/tables.md#search-every-file-in-a-folder). To write your own, see [Config plugins](plugins.md#config-plugins) | None |

## Source data

| Write this | Import from | What it reads |
|---|---|---|
| `csv("./items.csv")` | `static-db-builder/source/csv` | CSV. For several tables, `csv({ items: "./items.csv", shops: "./shops.csv" })` |
| `parquet("./items.parquet")` | `static-db-builder/source/parquet` | Parquet |
| `folder("./data")` | `static-db-builder/source/folder` | CSV and Parquet files directly in the folder. File names become table names, so use only ASCII letters, digits, and `_` |
| `fdl(url)` | `static-db-builder/source/fdl` | Tables of an FDL dataset. Requires `npm install -D @queria-io/fdl` |
| `views(source, { … })` | `static-db-builder/source/views` | Tables made with SQL from other source data. See [Make tables with SQL](../guides/tables.md#make-tables-with-sql) |

Options go in the second argument:

| Option | Functions | Description |
|---|---|---|
| `types` | `csv()` | DuckDB types of columns, as in `{ types: { code: "INTEGER" } }`. When the input names its tables, as in `csv({ items: … })`, write them by table: `{ types: { items: { code: "INTEGER" } } }`. See [Column types](#column-types) |
| `snapshotDir` | `csv()`, `parquet()`, `folder()` | Folder for a copy of the source data. The build reads this copy. It must be outside the folder of the index. Default: `.sdb/sources` |
| `version` | `fdl()` | Version to read: a number (`2.0.1`), a compatible range (`^2`), or a commit ID. Default: the latest version |
| `schema` | `fdl()` | Schema that holds the tables. Default: `main` |

- `csv()` and `parquet()` also take a list of files for one table, as in `csv(["a.csv", "b.csv"])`. The files must have the same columns in the same order. Write each path. Patterns such as `*.csv` are not supported.
- In a CSV, write the column names in the first line, and separate values with commas. Every line must have the same number of columns and the same line ending. Otherwise the build stops.
- The quote around a CSV value is `"`. A `'` is read as part of the value. A line that starts with `#` is read as data, not as a comment.
- The copy in `snapshotDir` has all of the source data, including columns you do not publish. Do not put it in Git or deploy it. Earlier copies are not deleted automatically.
- To read another format, write a [source plugin](plugins.md#source-plugins).

### Read FDL tables

Pass the URL of a dataset published with [FDL](https://fdl.queria.io) to `fdl()`. Run `npm install -D @queria-io/fdl` first (0.35 or later).

```ts
source: fdl(url, { schema: "sales" }),
```

- In `indexes`, write the names of the tables in the dataset.
- When the tables are not in the schema `main`, write the `schema`.
- SDB reads datasets published with FDL 2. It cannot read datasets published with FDL 0.x (`fdl-cli` on PyPI).

## Complete column names in the config

When you wrap the config in `defineConfig<Rows>()`, your editor completes the names of tables and columns, and shows an error for a column that does not exist. `sdb build` creates the type `Rows`, so build once before you write this.

```ts
// sdb.config.ts
import { defineConfig } from "static-db-builder/config"
import { csv } from "static-db-builder/source/csv"
import { exact, prefix } from "static-db-builder/engine/parquet"
import type { Rows } from "./src/sdb.generated.ts" // created by sdb build

export default defineConfig<Rows>({
  source: csv("./items.csv"),
  indexes: { items: { byId: exact("id"), suggest: prefix("title") } },
})
```

- When you change the columns of the source data, update the types with `npx sdb build --update`. If you write a new column before that, the error mentions `RunSdbBuild`.
- Until `sdb.generated.ts` exists, the `import type` line shows an error. Run `npx sdb build` anyway, and the error goes away.
- Your editor cannot check the column names in `order`. The build checks them.
- Without `defineConfig`, you get the same index.

## Column types

SDB decides the type of each column from the source data.

- For Parquet and FDL, it uses the types of the source data.
- For CSV, a column of only numbers becomes a number, only dates a date, and only true or false a boolean. If a value could not be written back in the same way, such as `000042` or `1.10`, or an integer does not fit in 32 bits, the whole column becomes text, and SDB shows the reason.
- Empty values in a CSV become `null`.

To choose a type yourself, write the name of the DuckDB type.

```ts
source: csv("./items.csv", { types: { code: "INTEGER" } })
// When the tables have names
source: csv({ items: "./items.csv", shops: "./shops.csv" }, { types: { items: { code: "INTEGER" } } })
```

### When a type changes

From the second build on, SDB checks that it can read the data with the same types as before. In these cases, the build stops and the previous index stays:

- A value cannot be read with the previous type
- A column that had no empty values now has one
- A column was added or removed
- An SDB update changed the version of a rule, such as [Japanese search](../guides/articles.md#match-japanese-spelling-variants)

If the change is fine, run `npx sdb build --update`. `sdb.generated.ts` changes too, so deploy the app as well.

The previous types are in the comment in `sdb.generated.ts` that starts with `// sdb:`. You can run a formatter on the file, but do not delete this line.

### Columns that are empty on some days

A column like this can stop a scheduled update. Leave out the rows with empty values with [`views()`](../guides/tables.md#make-tables-with-sql), or replace them with another value, as in `coalesce(price, '0')::integer as price`. This example leaves them out.

```ts
source: views(csv("./items.csv"), {
  items: "select * replace (price::integer as price) from items where price is not null",
})
```

### Choose the columns to publish

By default, all columns of the source data go in the index, and anyone who visits the site can read them. If there are columns you do not publish, write only the ones you publish in `select`.

```ts
select: { items: ["id", "title", "category"] }
```

## Output locations

```ts
export default {
  source, indexes,
  host: local("./apps/web/public/sdb"),      // default: local("./public/sdb")
  output: "./apps/web/src/sdb.generated.ts", // default: ./src/sdb.generated.ts
}
```

`host` is where the index goes, and `output` is where the file that your app imports goes. Import `local()` from `static-db-builder/host/local`.

- In `local()`, write a folder that holds only the index, inside the folder you publish as your site. Each build replaces everything in the folder, so SDB stops with an error if it has other files.
- SDB also stops, without overwriting it, if `output` is a file that SDB did not create.
- When your site is in a subfolder such as `/<repository>/`, pass [`from`](client.md#read-over-http) to `createClient` in the app.
- For other places, see [Hosts](hosts.md) and [Deployment and rollback](../guides/deploy.md).
