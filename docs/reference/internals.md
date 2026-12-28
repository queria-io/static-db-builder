---
description: The low-level API for declaring columns in code, and how files are split, described, and read.
sidebar:
  order: 9
---

# Internals and the low-level API

You do not need this page for normal use of SDB. Read it when you need something that searches in `sdb.config.ts`, as in [Getting started](../getting-started.md), cannot do, or when you want to know how SDB works.

- [Declare columns in code](#declare-columns-in-code): use the same declarations in the build and the app, without `sdb.generated.ts`
- [Low-level table declarations](#low-level-table-declarations): write search conditions as functions
- [How files are split](#how-files-are-split): the rules for splitting files, and the order in which the app reads them

## Declare columns in code

Usually, `sdb build` finds the column types and creates `sdb.generated.ts`. If you write the column types yourself, the build and the app can use the same declarations without this file.

Write the columns and searches in `search-spec.ts`.

```ts
import { integer, table, text } from "static-db-builder"
import { allRows, parquet, exact, prefix } from "static-db-builder/engine/parquet/client"
import { workersAssets } from "static-db-builder/host/workers-assets"

const articles = table({ id: integer(), title: text() })
export const spec = {
  indexes: {
    catalog: parquet(articles, {
      byId: exact(articles.id),
      suggest: prefix(articles.title),
      all: allRows(articles, { order: ["id"] }),
    }),
  },
  destination: {
    host: workersAssets(), pin: { bundled: true },
    path: "data", manifest: "manifest.json",
  },
} as const
```

```ts
// sdb.config.ts
import { parquet } from "static-db-builder/source/parquet"
import { spec } from "./search-spec.ts"

export default {
  ...spec,
  source: parquet("./articles.parquet"),
  outDir: "./dist",
}
```

When you run `sdb build`, the index is created in `dist/data`. Put it on your site, and call it in the app like this:

```ts
import { createClient } from "static-db-builder/client"
import { spec } from "./search-spec.ts"

const db = await createClient(spec, {
  async files(path) {
    const res = await fetch("/" + path)
    if (res.status === 404) return null
    if (!res.ok) throw Error(String(res.status))
    return res.arrayBuffer()
  },
})
const hits = await db.catalog.suggest("map") // { id: number, title: string }[]
const rows = await db.catalog.byId(42)       // passing a string is a type error
const list = await db.catalog.all()
```

### Column types

| Function | Value in your app | Notes |
|---|---|---|
| `text()` | `string` | |
| `integer()`, `real()` | `number` | |
| `bigint()` | `bigint` | Signed 64-bit |
| `boolean()` | `boolean` | |
| `date()` | `Date` | Midnight UTC |
| `timestamp()` | `Date` | Up to milliseconds. The build stops at a more precise value |
| `bytes()` | `Uint8Array` | A BLOB column. You cannot search, filter, or sort by it |
| `struct({ name: text(), size: integer() })` | An object | A STRUCT column. Its fields can be `null`. You cannot search, filter, or sort by it |
| `list(text())` | An array | Can be combined with `struct()` |
| `nullable(text())` | `string` or `null` | A column with empty values |

- Declare every column of the source data. The build stops if a column or a type is different, or if a column without `nullable()` has an empty value.
- If the column you search with `exact()` or `prefix()` has empty values, remove those rows from the source data.
- Write a `layout` that `sdb optimize` suggests in the build config, as in `tables: { byId: { layout: { buckets: 16 } } }`.

For examples with area conditions and arrays, see the [examples based on three services](https://github.com/udus122/static-db-builder/tree/main/examples).

## Low-level table declarations

Use these to write search conditions as functions. This example returns the rows with the same name that are also in the categories you pass.

`static-db-builder/engine/parquet/internals`, which it uses, holds the internal parts of the Parquet engine. They may change in any release.

```ts
import { exact } from "static-db-builder/engine/parquet/client"
import { type Destination } from "static-db-builder/engine/parquet/internals"
import { workersAssets } from "static-db-builder/host/workers-assets"

type Item = { id: string, label: string, category: string }
type Query = { value: string, categories: Set<string> }
export const indexes = {
  byLabel: exact<Query, Item>("label", {
    key: (q) => q.value,
    order: ["id"],
    accept: (q, row) => q.categories.has(row.category),
  }),
}
export const auxiliary = { categories: { kind: "plain", order: ["category"] } } as const
export const destination: Destination = {
  host: workersAssets(), path: "data", manifest: "meta.json", pin: {bundled: true},
}
```

The name of each search, such as `byLabel`, must be different across all tables.

### Prefix search example

```ts
import { prefix } from "static-db-builder/engine/parquet/client";
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals";
import manifest from "./out/data/v.json" with { type: "json" };

const indexes = { suggest: prefix("labels", "label", { order: ["id"] }) };
// files(path) returns a file of the same version as an ArrayBuffer
const db = await createClient({ indexes, destination }, { files, manifest });
const rows = await db.suggest("Wa");
```

### Open an index

In the app, open the index with `createTableClient`, not `createClient`. Pass the same `indexes`, `auxiliary`, and `destination` as in the build.

```ts
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals"
import { indexes, auxiliary, destination } from "./search-spec.ts"

const db = await createClient({ indexes, auxiliary, destination }, { files })
const rows = await db.byLabel({ value: "sample", categories: new Set(["guide"]) })
const categories = await db.categories.all<{ category: string }>()
```

- `files` and `range` are the same as in the [options of `createClient`](client.md#options).
- On Cloudflare Workers, create it for each request. To read the manifest fewer times, pass the result of `loadManifest({ destination }, { files })` as `manifest`.
- You write row types such as `Item` yourself. SDB does not check that they match the data.

### Replace the planner

The planner decides which file each row goes into, and which files a search reads. To change it, pass the same `planner` to both the build and the app. This example splits the rows into 16 files.

```ts
import { readPlanner, type Planner } from "static-db-builder/engine/parquet/internals"

export const planner: Planner = {
  plan(indexes, auxiliary) {
    const tables = readPlanner.plan(indexes, auxiliary)
    const labels = tables.byLabel
    if (labels.kind === "hash") labels.buckets = 16
    return tables
  },
}
```

| Field | Description | Where to pass it |
|---|---|---|
| `plan` | Decides how to split the files | Build and app |
| `open` | Decides which files a search reads | Build and app |
| `verify` | Checks that the plan matches the manifest | Build and app |
| `write` | Writes the files. Default: `defaultPlanner.write` | Build only |

You can change how the Parquet files are split. You cannot change the format of the files or the manifest.

## Build

The app also uses the search declarations, so write them in a separate file, and import them in `sdb.config.ts`.

```ts
// sdb.config.ts
import { fdl } from "static-db-builder/source/fdl"
import { indexes, destination, auxiliary } from "./search-spec.ts"

export default {
  source: fdl("https://example.org/items/"),
  table: "items",
  indexes,
  destination,
  outDir: "out",
  auxiliary,
}
```

### sdb build and build()

Run this in the folder that has `sdb.config.ts`. If you use TypeScript that Node.js cannot read as it is, such as imports without extensions, install `tsx`. SDB then uses it automatically.

```sh
npx sdb build
```

If it fails, the previous index stays. `sdb deploy` does not work with a config that declares columns in code, so upload the files yourself.

From a script, run it like this.

```ts
import { build } from "static-db-builder/engine/parquet/internals"
import config from "./sdb.config.ts"

await build(config)
```

These settings are available in this config.

| Setting | Description |
|---|---|
| `source` | [Source data](config.md#source-data). To read a local DuckDB database, write `{ catalog: "./items.db", version: "local" }`. When you change the database, change `version` too |
| `table` | The table that the searches use |
| `auxiliary` | Other tables that the app uses |
| `documents` | For `inverted()`, the table whose rows are counted as documents. By default, SDB counts the different values of the column that identifies the document |

With a version range such as `^2` in `fdl()`, SDB keeps using a compatible version until you change the range, even after an incompatible change to the dataset. The build stops if the version was withdrawn or has expired.

### Use the same searches for CSV and Parquet

When you declare columns in code, every column of a CSV is read as text. Leading zeros in IDs such as `001` are kept. Declare columns with empty values as `nullable(text())`. This example reads a CSV with the columns `id,title,category`.

```ts
// sdb.config.ts
import { table, text } from "static-db-builder"
import { contains, exact, parquet, prefix } from "static-db-builder/engine/parquet/client"
import { csv } from "static-db-builder/source/csv"
import { workersAssets } from "static-db-builder/host/workers-assets"

const items = table({ id: text(), title: text(), category: text() })
export default {
  source: csv("./items.csv"),
  indexes: { items: parquet(items, {
    byId: exact(items.id),
    suggest: prefix(items.title),
    search: contains(items.title, { filterBy: items.category }),
  }) },
  destination: {
    host: workersAssets(), path: "data", manifest: "manifest.json", pin: { bundled: true },
  },
  outDir: "./dist",
} as const
```

To read Parquet, change `source` to `input("./items.parquet")`, and add `import { parquet as input } from "static-db-builder/source/parquet"`. You call the searches in the same way for both.

```ts
await db.items.byId("001")
await db.items.suggest("Water")
await db.items.search("speaker", { where: { category: "audio" } })
```

- To read a CSV column as a number, for example, write its DuckDB type, as in `csv("./items.csv", { types: { price: "BIGINT" } })`, and declare it as `price: bigint()`.
- For [`select`](search.md#return-only-some-columns) of `contains`, import `containsSelect` from the same path as `contains`, and write `containsSelect(items.title, [items.id])`. Write `normalize`, `tokenize`, `position`, and `order` in the third argument.
- If you have several tables, write `source: parquet({ items: "items.parquet", cities: "cities.parquet" })` and `table: "items"`. You can use the other tables in `auxiliary` and `documents`.
- Do not change the files of the source data during the build.
- A copy of the source data stays in `.sdb/sources/`. It includes rows you do not publish, so do not put `.sdb/` in Git or deploy it.

### Point to Parquet files directly

You can also write a list of Parquet files and a version, without a source function. When you change the contents of the files, change `version` too.

```ts
const source = { files: ["./part-b.parquet", "./part-a.parquet"], version: "v1" }
const indexes = {
  byLabel: exact<string, Item>("label", { key: q => q, accept: () => true }),
}
await build({ source, indexes, destination, outDir: "./dist" })
```

- All files must have the same column names, order, and types.
- If you write the column types in `columns`, the build stops when the files have other types.
- You cannot use `schema`, `table`, `documents`, or `auxiliary`.
- The column you search with `exact` must be text.
- Rows with the same value come in the order of the files you wrote, and then in the order within each file. If you write `order`, it comes first.

## How files are split

SDB splits the rows into files so that one search reads little, and the number of files stays within the limit of the place you put them. This section explains the rules. Many of the values are targets that SDB chose, and they may change in any release.

### Exact search

A hash of the value you search decides which file a row goes into. The app does the same calculation, and reads that one file.

- One search reads at most 64 KiB. Change this with `limits.maxReadBytes` in `sdb.config.ts` (`destination.limits` when you declare columns in code). If the rows of one value are larger than this, their size is the limit for that value.
- The target average size of a file is a quarter of the limit. The number of files is a power of 2.
- SDB estimates the total size from the size of the files for Parquet, and from the compressed size of up to the first 65,536 rows for other source data. You can also write the number of rows in `rows`.
- When a file is over the limit, the values with many rows move to files of their own. Their numbers are recorded in `large` of the manifest. If the file is still over the limit, the build stops.

When SDB needs more files than the place allows, it does this:

- In a place that can serve part of a file, it puts rows in files of about 1 MiB on average, and makes a group of every 2,048 rows in the order of the values. The positions of the groups are recorded in the manifest. The app reads only the groups it needs, in one read. If you pass `files` to `createClient`, also pass `range`.
- In other places, it reduces the number of files to the limit. If one search then reads more than the limit, the build stops.

When you set up a [comparison with an index you choose](../guide/check.md#compare-with-an-index-that-you-choose), the new index replaces the previous one only if every result is the same, and the total and the 95th percentile of the amount read, the reads, and the round trips do not grow.

### Hash of text

Text values are split into files with the [bucket transform of Iceberg](https://iceberg.apache.org/spec/#bucket-transform-details). For 17 files, the manifest records `"hash": "bucket[17]"`. Codes made only of digits are treated as text too, so their leading zeros are kept.

### contains and inverted

`contains` and `inverted` create two kinds of files: the list of terms (the dictionary), and the rows of each term (the posting table). Both are split into files by the hash of the term. Below, B is the target amount for one read (64 KiB by default).

| Files | Target average size of a file |
|---|---|
| Dictionary | B ÷ (2 × `termsPerQuery`). B ÷ 8 for `contains`, and when `termsPerQuery` is 1 |
| Posting table | B ÷ 8 |

- Terms with many rows move to files of their own, starting with the most rows. These are the terms whose rows are larger than B ÷ 4. Their numbers are recorded in `large` of the manifest.
- Terms whose own file is larger than B are split further by the value of `filterBy`. Terms with at most `unfilteredDf` documents are not split, because a search may read them without a filter. `contains` works as if `unfilteredDf` were 1.
- The numbers of the files to read with a filter are recorded in `filtered` of the manifest. Rows with an empty value have a file of their own. The value of the column is checked again after reading, so you never get rows that do not match the filter.
- If there are not enough files, SDB splits into fewer. One read may then be larger than B, but the limits of the place are always kept.
- A file without rows is not created. It is recorded in `empty` of the manifest, and the app returns no rows without a read.
- The number of files of each table is recorded in `allocation` of the manifest.
- `contains` with `select` puts each term in one row, with the positions of the term instead of the rows.

### Check the file budget

To see how many files the build used, look at `fileBudget` in the return value of `build(config)`, or in the `SDB audit` line of the build log.

| Field | Description |
|---|---|
| `limit` | The most files allowed |
| `used` | Number of files used, including the manifest |
| `constrained` | Tables that were split into fewer files because of the limit. `requested` is the number without the limit, and `planned` is the number used |
| `queries` | Number of queries that the check ran |

Files are given first to the tables that need the fewest. The order in the config does not matter. The number for each table is in `engines.parquet.allocation`, and the number of file lists for prefix search is in `engines.parquet.directories`.

### Prefix search

Rows are sorted by the column you search, and rows next to each other go into the same file. Rows with the same value are sorted by `order`. To always get the same order, end `order` with a column whose values are all different. The column you search cannot have empty values.

SDB makes a list with the first and last value of each file. The app reads the list, and then only the files that match the input. SDB chooses one of three places for the list.

| Where | When |
|---|---|
| In the manifest | The list is small, and a separate file would not reduce the first read |
| One separate file | A separate file reduces the first read |
| Several files | Splitting reduces the first read by more than 1,000,000 bytes |

The 1,000,000 bytes assume 50 ms for a round trip and 20,000,000 bytes sent in a second. To choose yourself, write `prefix("name", { layout: { fileList: "paged" } })`. You can also compare them with [`sdb optimize`](../guide/optimize.md).

With a smaller `layout.buckets`, input that matches many rows takes fewer reads, and other input reads more.

These are the round trips until the first search is done. Later searches read only the files with rows. When the list is in several files, a search may take one more round trip to read the part it needs.

| Manifest | List | Round trips |
|---|---|---|
| Included in the app | In the manifest | 1 |
| Included in the app | In a separate file | 2 |
| Read from storage | In a separate file | 3 (including the check for the version in use) |

When the index is published with the app and you do not pass `manifest` to `createClient`, the app reads `manifest.json` first, which adds one round trip to the first two rows.

The numbers that SDB compared are in `engines.parquet.directoryCosts`: `inlineBytes` for the list in the manifest, `externalBytes` for a separate file, and `splitBytes` for several files. `chosen.reason` is the reason for the choice.

In a comparison with an index you choose, SDB checks that no search takes more round trips. A search may have more reads only if they run in parallel and it reads fewer bytes.

If a short input finds many rows and you show only the first few, you can read less by making a table with the ranks in advance. Write `auxiliary: { ranked: lookup("key", { order: ["rank"] }) }`, and call `db.ranked.get(key)` in the app. For a table where you use all the rows, write the column to sort by, as in `all("code")`. Import both from `static-db-builder/engine/parquet/internals`.

### Write your own upload

When `sdb deploy` does not support your storage, or when you declare columns in code, pass a function that saves a file to `publish` of the build result.

```ts
import { objectStorage } from "static-db-builder/host/object-storage"

// Publisher. config.destination has host: objectStorage() and pins the input version
const built = await build(config);
if (!built.publish) throw Error("Object storage host required");
await built.publish(put);

// App. files reads from the same root
const db = await createClient({
  indexes, destination: { host: objectStorage(), path: "data", manifest: "v.json", pin: { current: true } },
}, { files });
```

- The function must throw when it fails.
- Use one folder for each index, and do not publish from two places at the same time.
- `publish` saves all the files to `builds/<revision>/`, and then writes the version in use to `current.json`. When you build with `buildProject()`, it writes `current/<number>.json`.
- The app reads `current.json` once at the start, and then reads the files of that version. To read a fixed version, write `pin: { version }`.

### Compression

Files are compressed with zstd. The level is 9 for posting tables with `filterBy`, and 3 for the others. To store less, raise the level.

```ts
byId: exact("id", { layout: { zstdLevel: 9 } })
```

- Write an integer from 1 to 22. The value used is recorded in `zstd` of the manifest.
- When you declare columns in code, write `tables: { labels: { layout: { zstdLevel: 9 } } }` in the build config.
- You cannot set it for a table whose files are read in parts.

### Format numbers

The file formats have numbers. An app opens an index only when it knows the numbers.

| Where | What it covers |
|---|---|
| `format` in `manifest.json` | The fields that SDB reads. Currently 6 |
| `engines.<name>.format` in `manifest.json` | The files and the metadata of one engine |
| `format` in `current/<number>.json` | The file that names the version in use |
| `format` in `versions/<number>/<revision>.json` | The record of an uploaded version |

When an update of SDB changes a number, do this:

1. Run `npx sdb build`. Until you do, `sdb deploy` stops with an error.
2. Deploy the index and the app. Until then, the deployed app keeps reading the previous version.

- To go back to a version in an earlier format, run `sdb versions deploy` with the SDB that uploaded it.
- `sdb versions prune` does not delete a version that a deployed app uses, even if you deployed that app with an earlier SDB.
- When several projects deploy to the same folder of a bucket, update SDB in all of them at the same time. In a project that you did not update, `sdb deploy` and `sdb versions` may fail. Deployed apps keep working.

### File layout

```text
manifest.json
<build>/<engine>/<table>/<search>/...
```

- `<build>` is the first 16 characters of `revision` in the manifest. With `sdb deploy`, the folder is `builds/<revision>/` instead, and holds the manifest too.
- The Parquet engine names its files `0.parquet`, `1.parquet`, and so on. `all()` and `query()` write one file, `<table>/<search>.parquet`.
- When the list of files for a prefix search is in separate files, they are `list.0.json`, `list.1.json`, and so on, in the folder of the search.
- `contains` and `inverted` have the folders `terms`, `rare`, and `hot` under the folder of the search. With `tokenize: "trigram"` or a `normalize` that is not empty, these are one folder deeper, in a folder named after those settings. `contains` with `select` has only `rare`, in a folder whose name starts with `places`.
- Two tables, or two searches of one table, cannot have names that differ only in case. On file systems that ignore case, they would be the same file.
