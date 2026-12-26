---
description: The low-level API for declaring columns in code, and how files are split, described, and read.
sidebar:
  order: 9
---

# Internals and the low-level API

Read this page when writing searches in `sdb.config.ts`, as in [Getting started](../getting-started.md), is not enough. It covers:

- Declaring columns and searches in code, and sharing the declarations between the build and the app
- Low-level table declarations, where you write search conditions as functions
- How SDB splits the index files and how the app reads them

Most settings on this page override values that SDB chooses by itself. Without them, SDB still splits files to fit the limits of the host.

## Declare columns in code

Declare columns in code when you want to share column types between the build and the app without a generated file, or when you write search conditions as functions.

Write the columns and searches in `search-spec.ts`, and share it between the build and the app.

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

Put `dist/data`, created by `sdb build`, on your site. In the browser, call it like this:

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

- `integer()` and `real()` are number, `bigint()` is a signed 64-bit bigint, `text()` is string, and `boolean()` is boolean. `date()` is a Date at midnight UTC, and `timestamp()` is a Date with millisecond precision. The build rejects values with finer precision. `bytes()` is a Uint8Array, from a BLOB column. A `bytes()` column cannot be a search key, a `where` condition, or a sort key.
- `struct({ name: text(), size: integer() })` is an object, from a STRUCT column. Structs can hold lists and other structs, and lists can hold structs. The fields of a struct are nullable. A `struct()` column cannot be a search key, a `where` condition, or a sort key.
- The generated file keeps the column order of the last build. A source that only reorders its columns gives the same generated file, so deployed apps keep following new versions of the index.
- `nullable(list(nullable(text())))` is `(string | null)[] | null`. If the key of an exact or prefix search can be NULL, remove those rows from the input.
- The build checks every column of the input table. If a column was added or removed, has a different type, or has a NULL that is not allowed, convert the input or fix the declaration, and run the build again. Convert unsupported types before the build.
- To try a number of partitions, set it on the search, as in `exact("id", { layout: { buckets: 16 } })`. If you declare columns in code, add `tables: { byId: { layout: { buckets: 16 } } }` to the build config. A warning and `engines.parquet.bucketOverrides.byId` show the default and the value you set. The file count and read size are checked as usual. For a prefix search, `buckets` is the number of files that the sorted rows are split into. Fewer files mean fewer reads for prefixes that match many rows, and more bytes for the others.

The [examples based on three services](https://github.com/queria-io/static-db-builder/tree/main/examples) also show area conditions and arrays.

## Low-level table declarations

The functions below come from `static-db-builder/engine/parquet/internals`. This entry exposes the parts the Parquet engine is built from, and they can change in any release. Open table declarations that use them with `createTableClient`. For ordinary searches, use the engine declarations above and `createClient`. Index names of the Parquet engine are also used as the names of physical tables, so make them unique across groups.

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

Run the build only at build time. A Worker shares the search declarations and the host from the config, and creates its client with `createTableClient`.

```ts
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals"
import { indexes, auxiliary, destination } from "./search-spec.ts"

const db = await createClient({ indexes, auxiliary, destination }, { files })
const rows = await db.byLabel({ value: "sample", categories: new Set(["guide"]) })
const categories = await db.categories.all<{ category: string }>()
```

`files` takes a path relative to the host and returns the file as an ArrayBuffer. It returns null when there is no such file and throws when the request fails. SDB does not request a partition without rows, so a search throws `Missing index file` when `files` returns null. The planner decompresses files that are read whole. For partial reads, add `range(path, offset, length)`.

The client opens the manifest once and uses that version for its searches. In a Worker, create a client for each request. To reuse a manifest, pass the resolved value of `loadManifest({ destination }, { files })` as `manifest`. The build records the columns of the tables in the manifest, and the client checks them when it reads files. SDB does not guarantee that the TypeScript row types match the data. To compare columns with the previous version, set up a [comparison](../guide/check.md#compare-with-an-index-that-you-choose).

### Replace the planner

By default, the planner handles partitioning by key hash, partitioning by group value, and row groups in key order with byte-range reads. To change this, pass the same `planner` to both the build and the reader.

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

You can also replace `planner.open`, which decides what to read, and `planner.verify`, which checks the plan against the manifest. To change how files are written, set `planner: { ...planner, write }` in the build only. The default is `defaultPlanner.write` from `static-db-builder/engine/parquet/internals`. A replacement can change the layout of Parquet files that follow the same table and manifest contract.

## Build

Builds run on Node.js 22.18 or later. If you install SDB from a Git commit, choose a commit you can access. `prepare` creates `dist` during installation.

Node.js reads the build config. Keep the search declarations you share with a Worker in a separate file, as in the example above, and import them from the build config.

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

Run it in the directory that contains `sdb.config.ts`, which must be TypeScript that your version of Node.js can read. If you use imports without extensions, for example, add `tsx` to your project. SDB loads it automatically when it is installed.

```sh
npx sdb build
```

This passes the default export of the config to `build(config)`. On success, it prints the number of files and bytes. If a check fails, it keeps the previous output and exits with an error. For configs that declare columns in code, upload the output yourself. `sdb deploy` does not support them.

You can run the same build from a script.

```ts
import { build } from "static-db-builder/engine/parquet/internals"
import config from "./sdb.config.ts"

await build(config)
```

- `fdl(url)` reads the latest version of an FDL v2 dataset through its Iceberg catalog. `fdl(url, { version })` reads one version: a number such as `2.0.1`, the highest version compatible with a range such as `^2`, or a commit ID. With a range, an incompatible change to the dataset does not reach the index until you change the range. Install FDL.js with `npm install -D @queria-io/fdl`. The build stops if the version has expired or was withdrawn. If the destination pins a version, it must be the same one.
- To read a local DuckDB database, set `source` to `{ catalog: "./items.db", version: "local" }`.
- `table` is the input table shared by all indexes. The document count of an inverted index is the number of distinct document IDs. To use the row count of another table, name it in `documents`. Pass existing output tables in `auxiliary`.
- Every build checks the host limits and the column types. For Workers, the limit is 95,000 files including the manifest, with 25 MiB per file. The build reads the types and hashes of the output files and records them in the manifest. It does not stop because the index grew or the partitions are uneven.
- The CI of SDB itself checks every row and that builds are reproducible (`CI=true SDB_CI_REPRODUCE=1`). A normal build generates the index once.

### Use the same searches for CSV and Parquet

This example is for a CSV with the header `id,title,category`. To keep leading zeros in IDs, CSV columns are read as text by default, and empty values become NULL. Declare columns that allow missing values as `nullable(text())`.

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

For a Parquet file with the same three text columns, change the source to `import { parquet as input } from "static-db-builder/source/parquet"` and `input("./items.parquet")`. Numbers, dates, and other types keep their Parquet types. You call the searches in the same way after `sdb build`. In the browser, share only the declarations of the indexes and the destination, and leave out the imports for the build.

```ts
await db.items.byId("001")
await db.items.suggest("Water")
await db.items.search("speaker", { where: { category: "audio" } })
```

- The [`select`](search.md#common-settings) of `contains` in the config is a function of its own here. Import `containsSelect` from the same path as `contains`, and write `containsSelect(items.title, [items.id])`. The columns to return are the second argument, and `normalize`, `tokenize`, `position`, and `order` go in the third.
- With `csv("./items.csv", { types: { price: "BIGINT" } })`, DuckDB converts only `price` to an integer. Declare it as `price: bigint()` in the searches. Other columns stay text. The types apply to every input file. When the tables have names, write them by table. The build stops if a column is missing or a value cannot be converted.
- `csv(["a.csv", "b.csv"])` reads several files in order. The build stops if their column names, order, or types differ. For several tables, write `source: parquet({ items: "items.parquet", cities: "cities.parquet" })` and `table: "items"`, and use the other tables in `auxiliary` or `documents`.
- Do not change local files while they are being read. SDB saves the Parquet it read, and a list that includes the file order, in `.sdb/sources/`. The SHA-256 of the list becomes the version of the input. For CSV, the converted contents are used. The same contents are reused, but the index is generated every time.
- The copy of the input includes rows that you do not publish. Keep `.sdb/` out of Git and out of what you deploy. You can change the location with `csv(path, { snapshotDir: "../private-inputs" })`. Earlier copies are not deleted automatically.
- To read other formats, see [Source plugins](plugins.md#source-plugins).

### Parquet input with your own version

```ts
const source = { files: ["./part-b.parquet", "./part-a.parquet"], version: "v1" }
const indexes = {
  byLabel: exact<string, Item>("label", { key: q => q, accept: () => true }),
}
await build({ source, indexes, destination, outDir: "./dist" })
```

SDB reads files with the same column names, order, and types in the order of the array. Give each path separately. An empty array or mixed types is an error. `schema`, `table`, `documents`, and `auxiliary` are for catalog input. With direct input, if you leave out `columns`, the types are recorded from the output. Pass `columns` to compare them with the types you expect.

The key of an exact search is text. Other columns keep any type that DuckDB can read and write as Parquet. Nested values such as LIST are not expanded. Rows with the same key come back in the order of the files, and then in the order within each file. If you set `order`, it comes first, and ties keep the input order. For a catalog, the order is the one in which the rows were read, and it is not guaranteed to stay the same when the data is updated.

## How files are split

### Exact search

If you leave out `rows` for an exact search, SDB uses the total size of the input Parquet files. For a catalog, it compresses a sample of up to the first 65,536 rows with Zstd and estimates the total size from it. If the first rows are unusually wide or narrow, so is the estimate.

In the automatic layout, the read limit for one key is `max(64 KiB, size of the rows with that key alone)`. The target average size of a partition is a quarter of 64 KiB or half of the file size limit, whichever is smaller. The values 64 KiB and a quarter may change.

The number of partitions is rounded up to a power of 2. The files left after the manifest and the fixed outputs are shared among the automatic indexes.

- Within the file limit, partitions are read whole. If a partition exceeds the read limit, SDB checks each of its keys: a key whose rows alone, written as ordinary Zstd Parquet with a footer, exceed the limit moves to its own file. The rest is rewritten to the original partition with Parquet V2 encodings, or V1 when only one key is left. If it still exceeds the limit, the key with the most rows also moves to its own file if it is at least a quarter of the limit, estimated from its share of the rows, and so on until the rest fits. If no key is that large, the partitions are too few and the build stops. The manifest records only the number of the separate file in `large[table][key]`.
- Beyond the file limit, on a host without byte ranges, SDB uses as many partitions as fit and reads them whole. The build stops if the read limit cannot be met. On a host with byte ranges, SDB packs rows into Parquet files of about 1 MiB on average, sorted by key, with row groups of 2,048 rows. The manifest records the smallest and largest key, offset, and length of each group, and the footer needed to decode it. After the manifest is loaded, the matching groups are read as one continuous range. That range may exceed the limit if every row has the same key. If it contains other keys, the build stops.

You can change 64 KiB with `limits.maxReadBytes` in `sdb.config.ts` (`destination.limits` in the low-level API). `maxFiles` and `maxFile` of the host still apply after keys are separated. The limit for one key does not apply to a whole API call that looks up several keys.

With an automatic layout and a [comparison](../guide/check.md#compare-with-an-index-that-you-choose), SDB switches only if every answer is the same, and the total and p95 of bytes, reads, and round trips are each no larger than in the previous version. p95 is the value at the rank of 95% of the count, rounded up, in ascending order. Times are recorded but not used.

For partial reads, pass `range` in the second argument of `createClient`. The planner finds the range for a key in the manifest.

### Partitioning text keys

Exact searches, term dictionaries, posting tables, and tables split by a filter column use the [Iceberg bucket transform for strings](https://iceberg.apache.org/spec/#bucket-transform-details). For example, the manifest records `"hash": "bucket[17]"` for a table with 17 partitions. Codes made only of digits are text too, so they keep their leading zeros.

### Automatic layout of inverted indexes

For `contains` and `inverted`, SDB plans the term dictionary and the posting table separately. The posting table holds the rows for each term. Both are hash tables keyed by term. The client finds the partition from the manifest written by the build.

- SDB compresses up to the first 65,536 rows of each table with Zstd to estimate its size. With B as the target read size (64 KiB by default), the target average partition is B / (2 × `termsPerQuery`) for the dictionary and B / 8 for the posting table. `contains`, and `inverted` with `termsPerQuery` 1, use B / 8 for both. The dictionary looks up every term made from the input, so it may read more keys than `termsPerQuery`.
- In the posting table, a key whose row count times the average row width exceeds B / 4 gets its own file, starting with the keys with the most rows, as long as files are left. The manifest records the keys and file numbers in `large`.
- Searches with several terms read whole files. If there are not enough files, the number of partitions is reduced to a power of 2 that fits. B is a target for the layout. The file count and file size limits of the host are always met. A comparison with the previous version checks every answer, the totals, and p95, and also the read budget of the first query of each group.
- `contains` with `select` has one row for each term, made of lists. It uses Parquet V2 encodings, and compares the number of places instead of the row count to choose the terms that get their own file.
- A term is large if its postings, written alone as Zstd Parquet, exceed B. To skip small terms, SDB chooses which terms to try from the JSON size of the rows and the number of columns. This estimate is not a strict upper bound.
- Among large terms, those with a document count of at most `unfilteredDf` may be read without a filter, so each is kept in a single file. Those above `unfilteredDf` are split by `bucket[N]` of the `filterBy` value. `contains` works as if `unfilteredDf` were 1. NULL has its own partition. The column value is checked again after reading, so a hash collision never returns rows outside the filter.
- The number of partitions comes from the average size of the large terms, written one by one as a trial, and the read budget. It also accounts for the number needed to fit the largest term within the file size limit. It is a power of 2, capped by the number of distinct column values and by the files available per term after setting aside the one for NULL. The actual number and size of the files are checked afterwards.
- A partition without rows has no file. The manifest records these partitions in `empty`, one bit for each partition in base64. The client returns no rows for them without a request, and throws when any other file is missing.
- The manifest records, in `filtered`, the terms to read by filter value with their group numbers, and in `allocation`, the number of files used by each table. The manifest itself is not counted.

### Check the file budget

See `fileBudget` in the return value of `build(config)` or in the `SDB audit` line of the build log.

- `limit` combines the limits of the host and the config. `used` is the total number of files written by the plugins, plus the manifest. `engines.parquet.allocation` has the number of files of each Parquet table, and `engines.parquet.directories` the number of external range lists.
- Remaining files are given first to the tables that need the fewest. The order in the config does not matter.
- `constrained` lists only the tables whose partitions were reduced by the limit. `requested` is the number of partitions without the limit, and `planned` the number used. The actual number of files differs when there are empty partitions or separate files.
- `queries` is the number of queries run by the check. A search that reads several tables counts once per input.

### Range lists for prefix search

The input is one table. For a catalog, it is `labels` in the schema you set. For Parquet input, SDB reads the files as a table with that name. The text column `label` cannot be NULL. The planner chooses the number of files from the estimated compressed size and the files left. Rows are sorted by key and, for the same key, by `order`, and consecutive rows go into the same file. To make the order of ties fixed, end `order` with a unique column.

A prefix search uses a range list, which holds the smallest and largest key of each file. The planner compares keeping the list in `bounds` of the manifest, putting it in a separate file, and splitting it. If a separate file does not reduce the first transfer, the list stays in the manifest as long as it fits the host limits.

With static assets, the client decides which lists to load early from `directories` in the manifest of the same deployment. The example above bundles the manifest, and loads the first page only if there is an external range list. If you pass only `{ files }`, the client loads the manifest first, which adds one round trip.

If you declare columns in code, or use object storage that `sdb deploy` does not support, pass a function that saves files to `publish` of the checked build result. The function must throw when it fails. Use a separate root and a single publisher for each database.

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

`publish` writes every file to `builds/<revision>/`, and then records the version and the files to load early in `current.json`. With `buildProject()`, it writes `current/<number>.json` instead. The client reads this file once at startup, and then loads the manifest and the first pages of the same version in parallel. If the list of files to load early does not match the manifest, the client warns, ignores the extra ones, and reads the missing ones during the search. A damaged range list or a version mismatch is an error. With `pin: { version }`, which reads a pinned version directly, `current.json` is not used.

The smallest and largest keys of each Parquet file come from the key column as written. Whether to split the range list depends on the transfer time saved on the first search and the time of one more round trip. `engines.parquet.metadata.directories.labels.pages` in the manifest holds the first file number and size of each page and, only when the list is split, its smallest and largest key. Beyond the first page, the client loads only the pages that overlap the prefix and are not loaded yet, in parallel. Each client caches the pages and retries a page that failed to load the next time. With `memory` and a loaded manifest, clients share the pages, and even the first page is read only when a search needs it.

A comparison for prefix search checks that no search takes more round trips. More reads are allowed only if they run in parallel within an existing round trip and the total bytes of that search become smaller. The same size, or a saving in another search, does not count.

With a bundled manifest, the first search takes one round trip if the range list is in the manifest, and normally two if it is external. With object storage, it normally takes three, including `current.json`. After that, searches only load data. If the range list is split and a matching page is not loaded yet, that adds one round trip. The order is kept even when the same key spans files. An empty prefix returns an empty array.

When the range list is external, SDB compares reading the whole list with reading the first page and one more. The estimate for splitting includes the largest extra page and the growth of the manifest. SDB splits the list if the bytes saved exceed 1,000,000 and the files fit within the limit. In a tie, it uses one file. The file size limit of the host takes priority. This estimate does not cover the time for broad prefixes that span many pages, or for clients that stay open.

The 1,000,000 bytes assume 50 ms for one round trip and a transfer of 20,000,000 bytes per second. To decide with your other operations in mind, set it on the search, as in `prefix("name", { layout: { fileList: "paged" } })`. `"whole"` keeps the list in one file. `"paged"` splits it when that makes the first read smaller. The file count and file size limits win over both. `sdb optimize` measures and compares the two.

`engines.parquet.directoryCosts.labels` shows `inlineBytes` in the manifest, `externalBytes` for the external list and its reference, `wholeBytes` for the external list alone, the estimate `splitBytes` for splitting, `indexBytes` for the growth of the top-level index, and the reason in `chosen.reason`. If you override the values, `baseline` keeps the default decision.

When a short input has many matches, reading every row to show only the first few increases the amount read. If your app can compute ranks in advance, declare a helper table as `auxiliary: { ranked: lookup("key", { order: ["rank"] }) }` and read it with `db.ranked.get(key)`. For a helper table where you use every row, set the order with `all("code")`. Import both from `static-db-builder/engine/parquet/internals`.

### Compression by table

The default Zstd level is 9 for posting tables that have a filter column and for tables split by a filter column, and 3 for the others. To save storage, for example, set this on the search:

```ts
byId: exact("id", { layout: { zstdLevel: 9 } })
```

If you declare columns in code, add `tables: { labels: { layout: { zstdLevel: 9 } } }` to the build config.

The value is an integer from 1 to 22. `zstd` in the manifest records the default and the value used for each table. Setting it for a table that uses Snappy for partial reads is an error.

### Format numbers

| Where | What it covers |
|---|---|
| `format` in `manifest.json` | The fields that SDB reads. Currently 6 |
| `engines.<name>.format` in `manifest.json` | The files and the metadata of one engine |
| `format` in `current/<number>.json` | The file that names the version in use |
| `format` in `versions/<number>/<revision>.json` | The record of an uploaded version |

- A client opens an index only when these numbers are the ones it knows. When you update SDB to a version that changes one of them, build the index again and deploy it together with the app.
- A client ignores fields that it does not know, so SDB can add fields without changing a number.
- The number of the searches in `current/<number>.json` depends on the format numbers. After an update that changes them, `sdb deploy` stops until `sdb build` has written the generated code again. It then writes another file, and the deployed app keeps reading its own version.
- `sdb versions prune` never deletes a version that any file in `current/` names, whichever version of SDB wrote it. `sdb versions deploy` does not switch to a version from an earlier format. Use the version of SDB that uploaded it.
- When several projects deploy to the same folder of a bucket, update SDB in all of them together. An earlier SDB may not read the files in `current/` that a later one writes, and then its `sdb deploy` and `sdb versions` commands stop with an error. Deployed apps are not affected.

### File layout

```text
manifest.json
<build>/<engine>/<table>/<search>/...
```

- `<build>` is the first 16 characters of `revision` in the manifest. With `sdb deploy`, the folder is `builds/<revision>/` instead, and holds the manifest too.
- The Parquet engine names its files `0.parquet`, `1.parquet`, and so on. `all()` and `query()` write one file, `<table>/<search>.parquet`.
- The pages of an external range list are `list.0.json`, `list.1.json`, and so on, in the folder of the prefix search.
- `contains` and `inverted` have the folders `terms`, `rare`, and `hot` under the folder of the search. With `tokenize: "trigram"` or a `normalize` that is not empty, these are one folder deeper, in a folder named after those settings. `contains` with `select` has only `rare`, in a folder whose name starts with `places`.
- Names of tables, and names of searches of one table, must differ in more than case, because some file systems ignore it.
