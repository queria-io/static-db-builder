---
description: Settings in sdb.config.ts, column name completion, column types, and output locations.
sidebar:
  order: 1
---

# Configuration

These are the settings in the default export of `sdb.config.ts`. Only `source` and `indexes` are required. `sdb build` stops at a setting that does not exist, also in `source`, `host` and the search functions.

| Setting | Description | Default |
|---|---|---|
| `source` | Source data. See [Source data](#source-data) | None. Optional if a plugin sets it |
| `indexes` | Searches for each table. See [Search functions](search.md) | None. Optional if a plugin sets it |
| `queries` | Searches that span tables, such as `sql()` | None |
| `select` | Columns to publish, by table | Every column |
| `host` | Where to put the index. See [Hosts](hosts.md) | `local("./public/sdb")` |
| `output` | TypeScript file generated for your app | `./src/sdb.generated.ts` |
| `manifest` | Name of the file that describes the index | `"manifest.json"` |
| `limits` | `maxReadBytes`: the most bytes that one lookup may read. Raise it when single rows are larger, such as rows that hold a document or a geometry. `buildMemoryBytes`: the most memory that DuckDB may use during the build. Raise it when a large table stops the build with an out-of-memory error | `{ maxReadBytes: 65536, buildMemoryBytes: 2147483648 }` |
| `check` | Checks to run before switching to the new index. See [Check search results](../guide/check.md). `false` is the same as leaving it out | None |
| `plugins` | Plugins that fill in settings, such as [`dataFolder()`](../guide/tables.md#search-every-file-in-a-folder). To write your own, see [Config plugins](plugins.md#config-plugins) | None |

## Source data

| Write this | Import from | What it reads |
|---|---|---|
| `csv("./items.csv")` | `static-db-builder/source/csv` | CSV. For several tables, `csv({ items: "./items.csv", shops: "./shops.csv" })` |
| `parquet("./items.parquet")` | `static-db-builder/source/parquet` | Parquet |
| `folder("./data")` | `static-db-builder/source/folder` | CSV and Parquet files directly in the folder. File names become table names, so use only ASCII letters, digits, and `_` |
| `fdl(url)` | `static-db-builder/source/fdl` | Tables of an FDL dataset. Requires `npm install -D @queria-io/fdl` |
| `views(source, { … })` | `static-db-builder/source/views` | Tables made with SQL from another source. See [Make tables with SQL](../guide/tables.md#make-tables-with-sql) |

Options go in the second argument:

| Option | Functions | Description |
|---|---|---|
| `types` | `csv()` | DuckDB types of columns, as in `{ types: { code: "INTEGER" } }`. When the input names its tables, as in `csv({ items: … })`, write them by table: `{ types: { items: { code: "INTEGER" } } }`. See [Column types](#column-types) |
| `snapshotDir` | `csv()`, `parquet()`, `folder()` | Folder for the copy of the source that the build reads. Default: `.sdb/sources`. It must be outside the folder of the index |
| `version` | `fdl()` | Version to read: a number (`2.0.1`), a compatible range (`^2`), or a commit ID. Default: the latest version |
| `schema` | `fdl()` | Schema that holds the tables. Default: `main` |

- `csv()` and `parquet()` also take a list of files for one table, as in `csv(["a.csv", "b.csv"])`. The files must have the same columns in the same order. Write each path. Patterns such as `*.csv` are not supported.
- The first line of a CSV must have the column names, and values are separated by commas. Every line must have the same number of columns and the same line ending. Otherwise the build stops. Lines that start with `#` are rows. Only `"` encloses a value, so a `'` stays in it.
- The copy in `snapshotDir` contains every row and column of the source, including those you do not publish. Keep it out of Git and out of what you deploy. Earlier copies are not deleted automatically.
- To read another format, write a [source plugin](plugins.md#source-plugins).

### Read FDL tables

Pass the URL of a dataset published with [FDL](https://fdl.queria.io) to `fdl()`. Run `npm install -D @queria-io/fdl` first.

```ts
source: fdl(url, { schema: "sales" }),
```

- In `indexes`, write the names of the tables in the dataset.
- When the tables are not in the schema `main`, write the `schema`.
- SDB reads datasets published with FDL 2. It cannot read datasets published with FDL 0.x (`fdl-cli` on PyPI).

## Complete column names in the config

After the first build, wrap the config in `defineConfig<Rows>()`. Your editor then completes table and column names and reports names that do not exist.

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

- Completion shows the columns from the last build. When the columns of the source data change, update the types with `npx sdb build --update`. If you use a new column before that, the type error mentions `RunSdbBuild`.
- Until the generated file exists, the `import type` line shows an error. `sdb build` still runs, and the error goes away when it finishes.
- `order` can hold a DuckDB expression, so its column names are checked at build time.
- The build gives the same result without `defineConfig`.

## Column types

SDB takes types from the source data. Parquet files and catalogs keep their types. For CSV, a column becomes a number, boolean, or date only if every value can be turned back into its original text. Empty values become `null` and do not affect the type. Columns with values such as `000042` or `1.10`, or integers that do not fit in 32 bits, stay text, and SDB shows the reason. To choose a type, write the DuckDB type name.

```ts
source: csv("./items.csv", { types: { code: "INTEGER" } })
// When the tables have names
source: csv({ items: "./items.csv", shops: "./shops.csv" }, { types: { items: { code: "INTEGER" } } })
```

From the second build on, SDB checks that the data can still be read with the types in `sdb.generated.ts`. It reads them from the comment that starts with `// sdb:`, so you can run a formatter on the file, but keep that line. The build stops and keeps the previous index when:

- A value cannot be read with the previous type
- A column that had no empty values now has one
- A column was added or removed
- An SDB update changed the version of a rule, such as [Japanese search](../guide/articles.md#match-japanese-spelling-variants)

To accept the change, run `npx sdb build --update`. The generated code changes, so deploy the app as well.

If a column can be empty on some days, decide what to do with those rows, so that a scheduled update does not stop. For example, leave them out with [`views()`](../guide/tables.md#make-tables-with-sql), or replace the empty value with `coalesce(price, '0')::integer as price`:

```ts
source: views(csv("./items.csv"), {
  items: "select * replace (price::integer as price) from items where price is not null",
})
```

The index includes every column of the source data. If some columns must stay private, list the public ones in `select`.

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

`host` says where the index goes. Import `local()` from `static-db-builder/host/local`.

- Give `local()` a folder used only for the index, inside the folder that is served as your site. Each build replaces the whole folder, so SDB stops with an error if it contains other files.
- The app reads the index from the root of the site. For a site served at `/<repository>/`, such as GitHub Pages, write `from: "/<repository>/"`.
- Other places are listed in [Hosts](hosts.md).

If `output` points to a file that SDB did not generate, SDB stops without overwriting it. For cloud storage, see [Deploy and switch versions](../guide/deploy.md).
