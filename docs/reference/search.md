---
description: Search functions to write in indexes, and their settings.
sidebar:
  order: 2
---

# Search functions

Write these functions for each table in `indexes`. Unless noted, import them from `static-db-builder/engine/parquet`.

| Write this | What it returns |
|---|---|
| `exact("id")` | Rows whose column equals the input |
| `prefix("title")` | Rows whose column starts with the input |
| `contains("title")` | Rows whose column contains the input, which must have at least 2 characters |
| `inverted("title")` | Rows that contain any of the terms made from the input, with the terms that matched. See [Find similar strings](../guide/similar.md) |
| `covers("geometry")` | Areas that contain a latitude and longitude. See [Search by location](../guide/places.md) |
| `all()` | Every row |
| `query()` | Rows that match the conditions given in the call. See [Search with any condition](../guide/tables.md#search-with-any-condition) |
| `exact("id")` from `static-db-builder/engine/sstable` | Rows whose column equals the input, read from part of a single file. Experimental. See [Look up keys in one sorted file](#look-up-keys-in-one-sorted-file) |
| `pmtiles("name", { … })` from `static-db-builder/engine/pmtiles` | A PMTiles archive listed in the table, opened by name. See [Read tiles from PMTiles archives](#read-tiles-from-pmtiles-archives) |
| `nearest("embedding")` from `static-db-builder/engine/vector` | Rows whose vector is nearest to the input, nearest first. Experimental. See [Find the nearest vectors](#find-the-nearest-vectors) |
| `sqlite({ … })` from `static-db-builder/engine/sqlite` | Rows of a SQL query that the app writes, read from a SQLite file. Experimental. See [Query a table with SQL](#query-a-table-with-sql) |
| `grid("height", { axes: ["y", "x"] })` from `static-db-builder/engine/zarr` | The values of a range of cells of an array. Experimental. See [Read a range of an array](#read-a-range-of-an-array) |
| `pagefind({ … })` from `static-db-builder/engine/pagefind` | Rows whose text matches the words, most relevant first. See [Search articles](../guide/articles.md) |

## Common settings

`exact`, `prefix`, `all`, and `query` take `order` and `layout`, and `covers` takes `layout`. `prefix` also takes `normalize`. `contains` and `inverted` take all of the settings below, except that `select` and `position` are only for `contains`.

- `filterBy` takes one text column. You can pass values for it as `where` when you search. With several values, as in `where: { category: ["audio", "accessories"] }`, rows that match any of them are returned. Files for common terms are split by the value of `filterBy`, so adding `where` reduces the amount read.
- `contains` and `inverted` use an inverted index, which splits column values into short terms. Choose how with `tokenize`. `"bigram"` (default) takes every 2 characters, and `"trigram"` every 3, moving one character at a time. With `trigram`, fewer rows match each term, but there are more different terms, and the input of `contains` must have at least 3 characters.
- With `select`, `contains` returns only the columns you list, as in `contains("body", { select: ["id"] })`. The index then holds the positions of the terms instead of a copy of the text for each term, so it is smaller, and a search needs no term dictionary. Use it when the app needs only an ID, or gets the text elsewhere. A search reads the files of about one term for every 2 characters of the input, or every 3 with `trigram`, all at the same time. `select` cannot have the searched column, and cannot be used together with `filterBy`, `document`, or `layout.dictionary`. `preload` is not available.
- With `select`, `position` adds a number to each result under the name you give: how many characters come before the first match. With `contains("title", { select: ["id"], position: "at" })`, a result is `{ id: "001", at: 0 }` when the title starts with the input. The characters are counted after `normalize`, so do not use the number to cut the original text.
- `normalize` lists the conversions to apply before comparing text, in order. They apply to both the input and the source data. The returned rows keep the original text. The default for `contains`, `inverted`, and `prefix` is `["nfkc", "lowercase"]`, so `SPEAKER` finds "Speaker". To compare the text as it is, write `normalize: []`.

  | Conversion | Description |
  |---|---|
  | `"nfkc"` | Unicode NFKC normalization. Makes full-width and half-width characters the same. `①` and `1`, and `㈱` and `(株)`, also become the same |
  | `"lowercase"` | Converts to lowercase |

  With `inverted`, the terms that `terms()` returns are converted too, so compare them with converted text. `prefix` sorts the rows by the converted text, and adds it to the index as a column that searches do not return. `exact` has no conversion.
- If one document is split into several rows, set `document` to the column that identifies the document.
- `order` lists the column names or DuckDB expressions to sort the rows by, as in `order: ["price", "id"]`.
- When you call `contains` or `prefix`, `limit` sets the most rows to return, as in `db.items.search("speaker", { limit: 20 })`. Without it, every matching row is returned. The search reads the same files either way. `prefix` returns rows sorted by the column, and `order` sorts the rows with the same text. `contains` returns them in `order`, but a common term whose files are split by `filterBy` gives the rows of one group of values after another. To choose the rows by a score of your own, leave out `limit` and sort all of them.
- If you use `contains` only when an exact match finds nothing, call `db.items.search.preload(text)` together with the exact match to load the term dictionary early.
- `layout` changes how the index files are written. The results stay the same. By default, the build decides from the limits of the host and the size of the data. Use it when `sdb optimize` measured a setting and suggests it.

  | Setting | Searches | Description |
  |---|---|---|
  | `buckets` | All except `all` and `query` | Number of files to split into. More files mean smaller reads |
  | `zstdLevel` | All | Compression level, from 1 to 22 |
  | `fileList` | `prefix` | The list of files that a search reads first. `"whole"` keeps it in one file, and `"paged"` splits it |

  `contains` and `inverted` write the term dictionary and the rows of each term to separate files. Set them separately under `dictionary` and `postings`, as in `inverted("title", { layout: { dictionary: { buckets: 4 }, postings: { zstdLevel: 9 } } })`. With `filterBy`, the rows of common terms are split by its values, and `buckets` applies only to the other rows.

## Conditions of query()

These are the conditions and details that are not in [Search with any condition](../guide/tables.md#search-with-any-condition).

| Condition | How to write it |
|---|---|
| Compare text with its case and character width | `{ contains: "Speaker", normalize: [] }` |
| Match a condition, or empty | `{ gte: 100, orNull: true }` |
| The list contains a value | `{ has: "audio" }` |
| The list contains any of several values | `{ hasSome: ["audio", "video"] }` |
| The list contains all of several values | `{ hasEvery: ["audio", "video"] }` |

- Rows with an empty value match only `null` and conditions with `orNull: true`. `{ not: "audio" }` does not return them either.
- Use `orNull: true` when an empty value means "no limit" or "unknown". For example, `{ max_age: { gte: 30, orNull: true } }` also returns the rows without a maximum age.
- To sort by several columns, write `orderBy: [{ category: "asc" }, { price: "desc" }]`. Empty values come last in both ascending and descending order. Without `orderBy`, the rows come in the `order` of the config.
- Without `limit`, every matching row is returned.
- Columns that hold a list of values take `has`, `hasSome`, `hasEvery`, `null`, and `{ not: null }`. You cannot sort by them.
- A condition whose value is `undefined` is an error. To leave out a condition, leave its column out of `where`.

## Behavior of sql()

These are details of [Aggregate and join with SQL](../guide/tables.md#aggregate-and-join-with-sql).

- The syntax you can use is in the [README of Squirreling](https://github.com/hyparam/squirreling).
- Embedded values such as `${max}` are passed as values. They are not joined into the SQL text.
- The type of the result is not derived from the SQL. When you need it, write `db.sql<Type>`.
- Counts and totals of integers are returned as `number`. Totals above 2^53 lose precision.
- Empty values sort last.
- In a column that mixes characters above U+FFFF, such as emoji, with characters from U+E000 to U+FFFF, such as full-width letters, the order differs from `query()` and DuckDB.

## Look up many values at once

`exact()` of both engines also has `many()`, which takes a list of values and returns the rows of all of them.

```ts
const rows = await db.items.byId.many(["a1", "a2", "b7"])
```

- It reads less often than calling the search once for each value. The Parquet engine reads each file once, even when it holds several of the values. The engine for one sorted file reads neighboring parts in one range, so values that are close in the sort order, such as grid codes of one area, need only a few reads.
- Values without rows are left out, and repeated values count once. The rows of different values come in no fixed order, so group them by the column.

## Look up keys in one sorted file

This engine is experimental. `exact()` from `static-db-builder/engine/sstable` sorts the rows by the column, writes them to one file, and reads only the part that contains the matching rows. It returns the same rows as `exact()` of the Parquet engine. It works on hosts that can read byte ranges, such as `r2()`, `s3()`, and `objectStorage()`.

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/sstable"

indexes: { items: { byId: exact("id") } },
```

```ts
const rows = await db.items.byId("a1")
```

The client reads parts of files, which every place you can pass as `from` supports. If you write `files` yourself, write `range` too. See [Read over HTTP](client.md#read-over-http) and [Read from R2 in Cloudflare Workers](client.md#read-from-r2-in-cloudflare-workers).

- Each search creates a data file, `data.sst`, and an index file, `index.zst`. With `exact()` of the Parquet engine, the number of files grows with the number of rows. With this engine, it stays the same.
- The first search reads the whole index file, and the client keeps it. After that, each search reads part of `data.sst` once. The index file grows with the total size of the rows. Reuse the client instead of creating one for each search, or pass [`memory`](client.md#reuse-a-version-between-requests) to `createClient`.
- The column must be text, `integer`, or `bigint`, without empty values. When several rows have the same value, their order is not defined.
- The build stops on hosts that cannot read byte ranges, such as Workers static assets.
- Rows may be large, such as a BLOB of several hundred kilobytes. Raise [`limits.maxReadBytes`](config.md) to the size of the largest row.
- The file format is specific to SDB and may change in the next release. When it changes, rebuild the index.

## Find the nearest vectors

This engine is experimental. `nearest()` from `static-db-builder/engine/vector` returns the rows whose vector is nearest to the vector you pass. The column is a list of real numbers with the same length in every row, such as an embedding of a text or a set of indicators of a place.

```ts
// sdb.config.ts
import { nearest } from "static-db-builder/engine/vector"

indexes: {
  areas: { similar: nearest("features", { metric: "euclidean" }) },
},
```

```ts
const hits = await db.areas.similar(features, { limit: 5 })
// [{ row: { name: "…", features: [ … ] }, distance: 0.41 }, … ]
```

`features` is an array of numbers with the same length as the column. For a text or an image, compute it in your app with the model that made the column. To find rows similar to a row of the table, look that row up with another search and pass its vector:

```ts
// With byCode: exact("code") next to similar in indexes.areas
const [area] = await db.areas.byCode("13101")
const hits = await db.areas.similar(area.features, { limit: 6 })
// The first hit is the area itself, at distance 0.
```

| Setting | Description | Default |
|---|---|---|
| `metric` | `"cosine"` compares directions and ignores length. `"euclidean"` is the straight-line distance | `"cosine"` |

- The app reads every vector before its first search and compares the input with all of them, so the answer is exact. 220,000 vectors of 16 numbers take 13 MiB and about 20 ms for each search. For more or longer vectors, check the size and the time first.
- After that, a search reads only the rows it returns. `limit` sets how many, and its default is 10.
- Vectors are stored as 32-bit floats. The vector in a returned row has that precision.
- Rows at the same distance come back in the same order on every build.
- The build stops when a row has no vector, a vector of another length, or NULL, NaN or infinity in a vector. With `"cosine"`, it also stops for a vector of zeros.
- The host must serve byte ranges.
- The file format is specific to SDB and may change in the next release. When it changes, rebuild the index.

## Query a table with SQL

This engine is experimental. `sqlite()` from `static-db-builder/engine/sqlite` writes the table to a [SQLite](https://www.sqlite.org/) file, and your app runs SQL on it. SQLite reads only the pages of the file that a query needs. Use it when the conditions of a search are not known in advance, such as filters that a visitor combines freely.

```ts
// sdb.config.ts
import { sqlite } from "static-db-builder/engine/sqlite"

indexes: {
  rounds: { sql: sqlite({ indexes: [["prefecture_code", "end_date"], ["subsidy_id"]] }) },
},
```

```ts
const rows = await db.rounds.sql(
  "select title, end_date from rounds where prefecture_code = ? and end_date >= ? order by end_date limit 10",
  ["13", "2026-12-25"],
)
```

Install `@journeyapps/wa-sqlite` in your app. The engine runs SQLite as WebAssembly, and you pass that file with `useWasm()` before the first query.

```sh
npm install @journeyapps/wa-sqlite
```

```ts
// Node.js: pass the bytes of the file.
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { useWasm } from "static-db-builder/engine/sqlite/client"

const file = createRequire(import.meta.url).resolve("@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm")
useWasm(await readFile(file))
```

```ts
// Cloudflare Workers: import the file, and Wrangler passes it as a module.
import wasm from "@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"
import { useWasm } from "static-db-builder/engine/sqlite/client"

useWasm(wasm)
```

In a browser, `useWasm()` is not needed when your bundler serves the file next to the script, because SQLite fetches it by itself. Otherwise fetch the file and pass its bytes: `useWasm(await (await fetch(url)).arrayBuffer())`.

| Setting | Description |
|---|---|
| `indexes` | Optional. Columns of each index, as in `[["prefecture_code", "end_date"], ["subsidy_id"]]`. A query whose conditions start with the columns of an index reads little. Without an index for its conditions, a query reads the whole table |

- Rows are stored in the order of the first index. Put the index of your most common condition first, so that the rows of one query are next to each other in the file.
- The table name in SQL is the table name in the config. Each table has its own file, so a query reads one table.
- Write the SQL in your app, and pass input of users only as the values of `?`. SQL from a user can read other tables that the app has open.
- A query stops with an error when it reads more than 4 MiB. Add an index for its conditions, or pass `{ maxReadBytes }` as the third argument.
- Columns can be integer, bigint, text, real and boolean. Booleans are stored as 0 and 1. Leave other columns out with `select`.
- The file can only be read. Statements that change it fail.
- A client keeps up to 32 MiB of the parts it has read, and a query that needs them again reads nothing. In a server, keep one client, or pass [`memory`](client.md#reuse-a-version-between-requests) to `createClient` so that the clients of each request share the parts and the open file.
- Queries run one at a time, in the order they were called.
- The time of a query is mostly the number of reads. We measured version 0.17.0 on Cloudflare Workers in Tokyo, with a 13 MB file in R2. One read took about 25 ms. A query that made 8 reads took about 0.3 seconds when each request created a client, and no reads were needed to repeat it with `memory`. The Worker was 829 KiB after gzip and started in 19 ms.
- On the free plan of Workers, a request can use 10 ms of CPU time. In the same test, half of the requests that created a client used 9 ms or more, and one used 118 ms while 40 requests ran at once. With `memory`, half used 2 ms or less, and the highest was 17 ms. Use the paid plan.
- The host must serve byte ranges.

## Read a range of an array

This engine is experimental. `grid()` from `static-db-builder/engine/zarr` turns a column into an array and reads the cells in a range. Each row of the table gives one cell: the columns in `axes` hold its position as whole numbers from 0, and the first argument names the column with its value. Use it for values on a regular grid, such as elevation, population by mesh, or a series by time and place.

```ts
// sdb.config.ts
import { grid } from "static-db-builder/engine/zarr"

indexes: {
  meshes: { population: grid("population", { axes: ["y", "x"] }) },
},
```

```ts
// Rows 100 to 199 and columns 40 to 79
const { shape, data } = await db.meshes.population([100, 200], [40, 80])
// shape: [100, 40], data: Float32Array of 4,000 values, row by row
```

Make the position columns with [`views()`](../guide/tables.md#make-tables-with-sql) when the table has coordinates instead. This example puts points into cells of 0.01 degrees, counted from 20 degrees north and 122 degrees east, and the app computes the same numbers for the range it reads.

```ts
// sdb.config.ts
source: views(parquet({ points: "points.parquet" }), {
  meshes: `select floor((latitude - 20) / 0.01)::integer as y, floor((longitude - 122) / 0.01)::integer as x,
      sum(population)::float as population
    from points group by all`,
}),
```

```ts
const cell = (latitude: number, longitude: number) =>
  [Math.floor((latitude - 20) / 0.01), Math.floor((longitude - 122) / 0.01)] as const
const [south, west] = cell(35.6, 139.7)
const [north, east] = cell(35.7, 139.8)
const { shape, data } = await db.meshes.population([south, north + 1], [west, east + 1])
```

| Setting | Description | Default |
|---|---|---|
| `axes` | Columns with the position on each axis. Required | |
| `chunks` | Cells in one file on each axis. A read fetches every file that its ranges touch | `256` on every axis |
| `maxCells` | Cells that one read may return. A read of more cells fails before it fetches a file | `4194304`, which is 16 MiB |

- Values are stored as 32-bit floats. A cell without a row is `NaN`, and so is a cell past the end of an axis.
- A part of the array without any row has no file, so an array that is mostly empty stays small.
- The build stops when two rows have the same position, when a position is negative, or when a value or a position is NULL.
- The files are a [Zarr](https://zarr.dev/) v3 array with zstd-compressed chunks, under `zarr/<table>/<search>/` in the folder of the build. Other Zarr libraries read them too.
- The number of files counts toward the limit of the host. Use larger chunks when the build stops for it.

## Read tiles from PMTiles archives

`pmtiles()` from `static-db-builder/engine/pmtiles` places [PMTiles](https://docs.protomaps.com/pmtiles/) archives in the index, so that your app reads single tiles from them. The tiles can hold anything, such as maps, elevation, or a road network. The table has one row for each archive.

```ts
// sdb.config.ts
import { pmtiles } from "static-db-builder/engine/pmtiles"

indexes: {
  tilesets: { tiles: pmtiles("name", { file: "file", from: "https://example.com/tiles/" }) },
},
```

The search returns a source for the [pmtiles](https://www.npmjs.com/package/pmtiles) library.

```ts
import { PMTiles } from "pmtiles"

const roads = new PMTiles(db.tilesets.tiles("roads"))
const tile = await roads.getZxy(12, 3638, 1612)
```

| Setting | Description |
|---|---|
| `file` | Column with the path or URL of each archive. Required |
| `from` | Folder, or its URL, that the paths in `file` start from |
| `sha256` | Column with the SHA-256 of each archive. The build stops when a file does not match |
| `metadata` | Entries that the metadata of every archive must have, such as `{ spec: "my-tiles/1" }`. The build stops for other archives, and an app built with other entries does not open the index. Use it to keep an app from reading tiles in a format it does not know |

- Archives are copied as they are. The header and the root directory also go in the manifest, so opening an archive needs no request. Larger archives have further directories, and the library reads those when a tile needs them.
- The library keeps the directories it has read. To keep them between requests, pass one cache to every `PMTiles`, as in `new PMTiles(source, cache)`. The key of a source is a digest of its content, so one cache also works across versions.
- It works on hosts that can read byte ranges, such as `r2()`, `s3()`, and `objectStorage()`. The build stops on other hosts, such as Workers static assets. If you write `files` yourself, write `range` too.
- Each version holds a full copy of its archives, even of those that did not change. Delete old versions with `sdb versions prune`.
