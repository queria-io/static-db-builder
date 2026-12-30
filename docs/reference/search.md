---
description: Search functions to write in indexes, and their settings.
sidebar:
  order: 2
---

# Search functions

These are the functions you write for each table in `indexes` of the config. Import them from `static-db-builder/engine/parquet` unless the table shows another path. To decide which one to use, see [Engine comparison](../guides/engines.md).

| Write this | What it returns |
|---|---|
| `exact("id")` | Rows whose column equals the input |
| `prefix("title")` | Rows whose column starts with the input |
| `contains("title")` | Rows whose column contains the input, which must have at least 2 characters |
| `inverted("title")` | Rows with text similar to the input, with the terms that matched. See [Fuzzy search](../guides/similar.md) |
| `covers("geometry")` | Areas that contain a latitude and longitude. See [Geospatial search](../guides/places.md) |
| `all()` | Every row |
| `query()` | Rows that match the conditions given in the call. See [Search with any condition](../guides/tables.md#search-with-any-condition) |
| `exact("id")` from `static-db-builder/engine/sstable` | Rows whose column equals the input. For large tables that you update often. Experimental. See [Look up keys in one sorted file](#look-up-keys-in-one-sorted-file) |
| `pmtiles("name", { … })` from `static-db-builder/engine/pmtiles` | Tiles, such as map tiles. See [Read tiles from PMTiles archives](#read-tiles-from-pmtiles-archives) |
| `nearest("embedding")` from `static-db-builder/engine/vector` | Rows whose vector is nearest to the input, nearest first. Experimental. See [Find the nearest vectors](#find-the-nearest-vectors) |
| `sqlite({ … })` from `static-db-builder/engine/sqlite` | Results of SQL. For large tables. Experimental. See [Query a table with SQL](#query-a-table-with-sql) |
| `grid("height", { axes: ["y", "x"] })` from `static-db-builder/engine/zarr` | A range of values on a grid. Experimental. See [Read a range of an array](#read-a-range-of-an-array) |
| `pagefind({ … })` from `static-db-builder/engine/pagefind` | Articles that match the words, most relevant first. See [Full-text search](../guides/articles.md) |

## Common settings

Write these settings in the second argument of the functions from `static-db-builder/engine/parquet`. With `all()` and `query()`, write them in the first.

| Setting | Functions | Description |
|---|---|---|
| [`order`](#order-and-number-of-results) | `exact`, `prefix`, `contains`, `inverted`, `all`, `query` | Order of the rows in the results |
| [`filterBy`](#filters) | `contains`, `inverted` | Column to filter by while searching |
| [`normalize`](#case-and-character-width) | `prefix`, `contains`, `inverted` | Which characters count as the same |
| [`tokenize`](#how-text-is-split) | `contains`, `inverted` | How many characters to split the text into |
| [`document`](#how-text-is-split) | `contains`, `inverted` | Column that identifies the document, when one document is split into several rows |
| [`select`, `position`](#return-only-some-columns) | `contains` | Columns to include in the results, and where the text was found |
| [`layout`](#how-files-are-split) | All | How the files are split and compressed |

### Order and number of results

In `order`, write column names or DuckDB expressions, with the most important first, as in `order: ["price", "id"]`.

When you call `contains` or `prefix`, you can pass `limit` to return fewer rows. Without it, you get every row that was found. SDB reads the same files either way.

```ts
await db.items.search("speaker", { limit: 20 })
```

- `prefix` returns rows in the order of the column you search. `order` only decides the order of rows with the same value in that column.
- `contains` returns rows in `order`. However, with `filterBy`, for words found in many rows, the rows may come grouped by the value of `filterBy`.
- To pick the top rows in an order of your own, do not pass `limit`. Sort all the rows, and then pick.

### Filters

When you write one text column in `filterBy`, you can filter with `where` when you search. With several values, you get the rows that match any of them.

```ts
await db.items.search("speaker", { where: { category: ["audio", "accessories"] } })
```

For words found in many rows, filtering also reduces the amount read.

### Case and character width

`contains`, `inverted`, and `prefix` ignore the difference between upper and lower case, and between full-width and half-width characters. `SPEAKER` finds "Speaker". The rows you get keep the original text.

To tell them apart, write `normalize: []`. The default is `["nfkc", "lowercase"]`.

| Value | Description |
|---|---|
| `"nfkc"` | Treats full-width and half-width characters, and similar pairs, as the same (Unicode NFKC normalization). `①` and `1`, and `㈱` and `(株)`, also become the same |
| `"lowercase"` | Treats upper and lower case as the same |

- `exact` always tells them apart.
- The terms that `terms()` of `inverted` returns are already converted, for example to lowercase. Convert other text in the same way before you compare it with them.
- `prefix` sorts the rows by the converted text.

### How text is split

`contains` and `inverted` split the text of a column into short terms to make the index. Choose how with `tokenize`.

| Value | How it splits | When to use it |
|---|---|---|
| `"bigram"` (default) | Every 2 characters, moving one at a time | You also search with 2 characters |
| `"trigram"` | Every 3 characters, moving one at a time | There are many rows, and 2 characters match too many of them. The input of `contains` must then have at least 3 characters |

If you split one document into several rows, write the column that identifies the document in `document`.

Before it reads rows, `contains` looks up the terms of the input in the files of the dictionary. If you use `contains` only when an exact match finds nothing, call `db.items.search.preload(text)` with the same input at the same time as the exact match. The dictionary is then already read, and the wait is shorter.

### Return only some columns

With `select`, `contains` returns only the columns you write, as in `contains("body", { select: ["id"] })`. The index also gets smaller. Use it when you need only the ID, or get the text from somewhere else.

With `position` as well, each result has the place where the text was first found, under the name you give. The value is the number of characters before it. With `contains("title", { select: ["id"], position: "at" })`, a row found at the start of the title is `{ id: "001", at: 0 }`.

- You cannot write the column you search in `select`.
- You cannot use it together with `filterBy`, `document`, or `layout.dictionary`. `preload` is not available either.
- `position` counts the characters after `normalize` converts them. Do not use it to cut the original text.

### How files are split

`layout` decides how the files of the index are split and compressed. The results do not change. You usually do not need it, because SDB decides from the limits of the host and the amount of data. Write it when [`sdb optimize`](../guides/optimize.md) suggests it.

| Setting | Functions | Description |
|---|---|---|
| `buckets` | All except `all` and `query` | Number of files to split into. With more, each search reads less, and there are more files |
| `zstdLevel` | All | Compression level, from 1 to 22 |
| `fileList` | `prefix` | How the list of files is stored. `"whole"` keeps it in one file, and `"paged"` splits it |

`contains` and `inverted` have files for the list of terms (`dictionary`) and files for the rows (`postings`). Write their settings separately.

```ts
inverted("title", { layout: { dictionary: { buckets: 4 }, postings: { zstdLevel: 9 } } })
```

With `filterBy`, the files of terms found in many rows are split by the value of `filterBy`. `buckets` applies only to the rows of the other terms.

## Conditions of query()

The basic conditions are in [Search with any condition](../guides/tables.md#search-with-any-condition). These are the other conditions, and details.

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

The basics are in [Aggregate and join with SQL](../guides/tables.md#aggregate-and-join-with-sql).

- The syntax you can use is in the [README of Squirreling](https://github.com/hyparam/squirreling).
- A value such as `${max}` is treated as a value, not as part of the SQL. You can pass values that users enter as they are.
- To give the result a type, write `db.sql<Type>`.
- Counts and totals of integers are returned as `number`. Totals above 2^53 lose precision.
- Empty values sort last.
- In a column that mixes characters above U+FFFF, such as emoji, with characters from U+E000 to U+FFFF, such as full-width letters, the order differs from `query()` and DuckDB.

## Look up many values at once

To search for several values with `exact()`, use `many()`. It reads fewer times than searching for them one by one.

```ts
const rows = await db.items.byId.many(["a1", "a2", "b7"])
```

- The rows do not come in the order of the values you pass. Use the value of the column to tell which row belongs to which value.
- Values that are not found are not in the results. If you pass the same value twice, its rows come once.
- It works with `exact()` of both `parquet` and `sstable`. With `sstable`, values close to each other, such as grid codes of one area, need especially few reads.

## Look up keys in one sorted file

`exact()` from `static-db-builder/engine/sstable` puts all rows in one file, and a search reads only the part it needs. It returns the same rows as `exact()` from `engine/parquet`. The number of files does not grow with the rows, so writing costs less when you update a large table often.

This engine is experimental. It works in [places that can serve part of a file](hosts.md#limits).

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/sstable"

indexes: { items: { byId: exact("id") } },
```

```ts
const rows = await db.items.byId("a1")
```

- The column you search must be text or integers, without empty values.
- When several rows have the same value, their order is not fixed.
- Each search has a data file, `data.sst`, and a file that says where the rows are, `index.zst`.
- The first search reads all of `index.zst`. After that, each search reads part of `data.sst` once. Keep using `db`, or pass [`memory`](client.md#reuse-a-version-between-requests) to `createClient`, so that `index.zst` is not read again and again.
- `exact("id", { zstdLevel: 9 })` sets the Zstandard compression level of the data, an integer from 1 to 19. A higher level makes `data.sst` smaller and the build slower. Searches and their results stay the same. The default is 3.
- For tables with large rows, set [`limits.maxReadBytes`](config.md) to at least the size of the largest row.
- When you pass `files` to `createClient`, also pass `range`.
- The file format may change in any release. When it changes, build the index again.

SSTable reads use `fzstd` by default. On runtimes that support `zstdDecompressSync` in `node:zlib`, pass `--conditions=sdb-native-zstd` to Node.js or add `sdb-native-zstd` to your bundler’s resolution conditions to opt into native decoding. Existing files work without a rebuild. Keep the default for browsers.

## Find the nearest vectors

`nearest()` from `static-db-builder/engine/vector` returns the rows closest to the list of numbers (vector) you pass, closest first. Use it to find text with a similar meaning, or places with similar features.

The column holds a list of numbers, with the same length in every row. To search by the meaning of text, put embeddings of the text in it.

This engine is experimental. It works in [places that can serve part of a file](hosts.md#limits).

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

In `features`, pass an array of numbers with the same length as in the column. To search with text or an image, make the vector in your app with the same model that made the column.

To find rows similar to a row in the table, get that row first, and pass its vector.

```ts
// With byCode: exact("code") next to similar in indexes.areas
const [area] = await db.areas.byCode("13101")
const hits = await db.areas.similar(area.features, { limit: 6 })
// The first hit is the area itself, at distance 0.
```

| Setting | Description | Default |
|---|---|---|
| `metric` | How to measure closeness. `"cosine"` compares only the direction of the vectors. `"euclidean"` compares the straight-line distance | `"cosine"` |

- The first search reads all the vectors. With 220,000 vectors of length 16, it read 13 MiB, and one search took about 20 ms. If you have more or longer vectors, check the amount read and the time first.
- Later searches read only the rows they return.
- SDB compares the input with every vector, so it does not miss a closer row.
- `limit` sets how many rows to return. Default: 10.
- Vectors are stored as 32-bit floating-point numbers. The vectors in the results have that precision too.
- The build stops when a row has no vector, a vector of another length, or a vector with NULL, NaN, or infinity. With `"cosine"`, it also stops for a vector of only zeros.
- The file format may change in any release. When it changes, build the index again.

## Query a table with SQL

With `sqlite()` from `static-db-builder/engine/sqlite`, you can search a large table with SQL. SDB puts the table in a [SQLite](https://www.sqlite.org/) file, and a search reads only the parts it needs. It suits searches where users combine conditions freely.

This engine is experimental. It works in [places that can serve part of a file](hosts.md#limits).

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

### Set up SQLite

Install `@journeyapps/wa-sqlite` in your app.

```sh
npm install @journeyapps/wa-sqlite
```

In Node.js and Cloudflare Workers, pass the WASM file of SQLite to `useWasm()` before the first search.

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

In a browser, you usually do not need `useWasm()`. If you get an error that the WASM file is not found, fetch the file and pass it: `useWasm(await (await fetch(url)).arrayBuffer())`.

### Add indexes

| Setting | Description |
|---|---|
| `indexes` | Columns of the conditions you use often. Write the columns of each SQLite index, as in `[["prefecture_code", "end_date"], ["subsidy_id"]]`. Optional |

With an index that starts with the columns you use in `where`, a search reads little. Without one, it reads the whole table. Write the index for your most common condition first. The rows are stored in that order, which reduces the amount read even more.

### Notes on writing SQL

- Always pass user input as the values of `?`. If you run SQL that comes from a user, it may read other tables that the app has open.
- In SQL, use the table name from the config.
- One SQL statement can use one table. You cannot join it with other tables.
- A search stops with an error when it reads more than 4 MiB. Add an index for its conditions, or raise the limit by passing `{ maxReadBytes }` as the third argument.
- Columns can be integers, text, floating-point numbers, and booleans. Booleans become 0 and 1. Leave out columns of other types with `select` in the config.
- You cannot change the data.
- Searches that you call at the same time run one after another.

### Speed

The number of reads decides most of the time. The client remembers up to 32 MiB of the parts it has read. On a server, keep using `db`, or pass [`memory`](client.md#reuse-a-version-between-requests) to `createClient`.

These are measurements on Cloudflare Workers in Tokyo, with a 13 MB file in R2 (SDB 0.17.0).

| | Without `memory` | With `memory` |
|---|---|---|
| Time of a search with 8 reads | About 0.3 seconds | No reads from the second time on |
| Median CPU time | 9 ms | 2 ms |
| Highest CPU time with 40 requests at once | 118 ms | 17 ms |

One read took about 25 ms. The Worker was 829 KiB after gzip and started in 19 ms. On the free plan of Workers, a request can use 10 ms of CPU time, so use the paid plan.

## Read a range of an array

`grid()` from `static-db-builder/engine/zarr` reads a range of values on a grid. Use it for elevation, population by grid cell, or numbers by time and place.

Each row of the table is one cell of the grid. Put the position of the cell in columns as whole numbers from 0, and write those columns in `axes`. The first argument is the column with the value.

This engine is experimental.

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

### Make positions from latitude and longitude

If the table has only latitude and longitude, make the position columns with [`views()`](../guides/tables.md#make-tables-with-sql). This example starts at 20 degrees north and 122 degrees east, and makes cells of 0.01 degrees.

```ts
// sdb.config.ts
source: views(parquet({ points: "points.parquet" }), {
  meshes: `select floor((latitude - 20) / 0.01)::integer as y, floor((longitude - 122) / 0.01)::integer as x,
      sum(population)::float as population
    from points group by all`,
}),
```

In the app, calculate the range with the same formula.

```ts
const cell = (latitude: number, longitude: number) =>
  [Math.floor((latitude - 20) / 0.01), Math.floor((longitude - 122) / 0.01)] as const
const [south, west] = cell(35.6, 139.7)
const [north, east] = cell(35.7, 139.8)
const { shape, data } = await db.meshes.population([south, north + 1], [west, east + 1])
```

| Setting | Description | Default |
|---|---|---|
| `axes` | Columns with the position of the cell | Required |
| `chunks` | Number of cells in one file, for each axis | `256` on every axis |
| `maxCells` | Most cells that you can read at once. Above it, you get an error before anything is read | `4194304`, which is 16 MiB |

- Cells without a row, and cells outside the grid, are `NaN`.
- Values are stored as 32-bit floating-point numbers.
- The build stops when two rows have the same position, when a position is negative, or when a value or a position is NULL.
- If the build stops because there are more files than the place allows, make `chunks` larger. Parts without any row have no file.
- The files are in the [Zarr](https://zarr.dev/) v3 format, in `zarr/<table>/<search>/`. You can also read them with other Zarr libraries.

## Read tiles from PMTiles archives

With `pmtiles()` from `static-db-builder/engine/pmtiles`, your app can read single tiles from [PMTiles](https://docs.protomaps.com/pmtiles/) files. Use it for tiles of maps, elevation, or a road network. It works in [places that can serve part of a file](hosts.md#limits).

The table of the source data has one row for each PMTiles file. In this example, the `name` column has the name of the tiles, and the `file` column has the path of the file.

```ts
// sdb.config.ts
import { pmtiles } from "static-db-builder/engine/pmtiles"

indexes: {
  tilesets: { tiles: pmtiles("name", { file: "file", from: "https://example.com/tiles/" }) },
},
```

Pass the result of the search to `PMTiles` of the [pmtiles](https://www.npmjs.com/package/pmtiles) library to read tiles.

```ts
import { PMTiles } from "pmtiles"

const roads = new PMTiles(db.tilesets.tiles("roads"))
const tile = await roads.getZxy(12, 3638, 1612)
```

| Setting | Description |
|---|---|
| `file` | Column with the path or URL of the file. Required |
| `from` | Folder or URL that the paths in `file` start from |
| `sha256` | Column with the SHA-256 of the file. The build stops when the contents do not match |
| `metadata` | Values that identify the format of the tiles, as in `{ spec: "my-tiles/1" }`. The build stops when the metadata of a PMTiles file is different. The app also does not read an index built with other values |

- The files are copied as they are.
- Each version has a copy of all the files. If they are large, [delete old versions](../guides/deploy.md) to store less.
- On a server, pass the same cache for all requests, as in `new PMTiles(source, cache)`, to read fewer times. The same cache also works after the version changes.
- When you pass `files` to `createClient`, also pass `range`.
