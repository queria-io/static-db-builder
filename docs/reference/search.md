---
description: Search functions to configure in indexes, along with their options and behavior.
sidebar:
  order: 2
---

# Search functions

Configure these functions per table under `indexes` in `sdb.config.ts`. Unless another import path is shown, import them from `static-db-builder/engine/parquet`. For help choosing an engine, see [Engine comparison](../guides/engines.md).

| Function | Returns |
|---|---|
| `exact("id")` | Rows whose column equals the input |
| `prefix("title")` | Rows whose column starts with the input |
| `contains("title")` | Rows whose column contains the input (at least 2 characters) |
| `inverted("title")` | Rows with similar text and their matching terms. See [Fuzzy search](../guides/similar.md) |
| `covers("geometry")` | Polygons containing a latitude and longitude. See [Geospatial search](../guides/places.md) |
| `all()` | Every row in the table |
| `query()` | Rows matching runtime filter and sort criteria. See [Search with any condition](../guides/tables.md#search-with-any-condition) |
| `exact("id")` from `static-db-builder/engine/sstable` | Exact lookups in a single sorted file for large, frequently updated tables (experimental). See [Look up keys in one sorted file](#look-up-keys-in-one-sorted-file) |
| `pmtiles("name", { … })` from `static-db-builder/engine/pmtiles` | Single tiles from PMTiles archives. See [Read tiles from PMTiles archives](#read-tiles-from-pmtiles-archives) |
| `nearest("embedding")` from `static-db-builder/engine/vector` | Nearest rows to a query vector, closest first (experimental). See [Find the nearest vectors](#find-the-nearest-vectors) |
| `sqlite({ … })` from `static-db-builder/engine/sqlite` | SQL query results over a large table (experimental). See [Query a table with SQL](#query-a-table-with-sql) |
| `grid("height", { axes: ["y", "x"] })` from `static-db-builder/engine/zarr` | A slice of values from a multidimensional grid (experimental). See [Read a range of an array](#read-a-range-of-an-array) |
| `pagefind({ … })` from `static-db-builder/engine/pagefind` | Full-text search results ranked by relevance. See [Full-text search](../guides/articles.md) |

## Common settings (Parquet engine)

Pass these options in the second argument of `static-db-builder/engine/parquet` functions (or the first argument of `all()` and `query()`).

| Setting | Functions | Description |
|---|---|---|
| [`order`](#order-and-number-of-results) | `exact`, `prefix`, `contains`, `inverted`, `all`, `query` | Result row order |
| [`postingRows`](#substring-pagination) | `contains` | Maximum number of candidate rows per batch for each token |
| [`filterBy`](#filters) | `contains`, `inverted` | Column available for filtering with `where` |
| [`normalize`](#case-and-character-width) | `prefix`, `contains`, `inverted` | Character normalization applied when indexing and querying |
| [`tokenize`](#how-text-is-split) | `contains`, `inverted` | N-gram tokenization length |
| [`document`](#how-text-is-split) | `contains`, `inverted` | Document identifier column when one document spans multiple rows |
| [`select`, `position`](#return-only-some-columns) | `contains` | Subset of columns to return and match character offset |
| [`access`](#fuzzy-and-geospatial-options) | `inverted` | Query-access hints (`termsPerQuery`, `readAhead`, `unfilteredDf`) |
| [`level`](#fuzzy-and-geospatial-options) | `covers` | Spatial grid resolution (1 to 15, default `15`) |
| [`layout`](#how-files-are-split) | All | File partitioning and compression overrides |

### Order and number of results

Pass column names or DuckDB expressions to `order` in priority order, such as `order: ["price", "id"]`.

When querying `contains` or `prefix`, pass `limit` to cap the number of returned rows. Without `limit`, all matching rows are returned.

```ts
await db.items.search("speaker", { limit: 20 })
```

- `prefix` returns rows sorted by the indexed column; `order` breaks ties among equal values.
- `contains` returns rows in `order`. However, when `filterBy` is set, high-frequency terms may return rows grouped by the `filterBy` value.
- To take top rows in a custom order, omit `limit`, sort all returned rows, and slice.

### Substring pagination

`db.items.search.page(text, { limit, where, cursor, signal })` is available for Parquet `contains()` indexes without `select`. Pass a positive integer for `limit`. You can omit `where`, `cursor` and `signal`.

- `rows` contains up to `limit` matches. SDB looks for one more match to determine `hasMore`.
- `nextCursor` is an opaque object held in memory. Pass it to the same search function with the same text and filter. It cannot be serialized. On the last page, `hasMore` is `false` and `nextCursor` is `undefined`.

Omitting `postingRows` keeps candidate lists intact. With `postingRows: "auto"`, the build chooses the sizes from compressed samples of the table:

- A batch of a long list is large enough to be worth a round trip, usually 256 to 1,024 rows. Rows with many columns get smaller batches.
- Files that several short lists share, and the files of the term dictionary, hold about as many bytes of rows as a file needs without any rows.
- If the files exceed the limit of the host, each holds more rows until they fit.

Text with many distinct characters, such as Japanese, Chinese or Korean, can need several times more files than without `"auto"`. Each search reads less in return. To set the batch size yourself, set `postingRows` to a positive integer and rebuild. This applies to long lists only, and shared files keep their default size. A smaller value can reduce first-page reads but increases the number of files. [Run `sdb optimize`](../guides/optimize.md) to compare sizes on your workload.

Batches can mix different `filterBy` values. Omit `postingRows` to keep frequent terms partitioned by filter value.

SDB writes these batches in Parquet V2. When a token spans multiple batches, each batch gets its own file if the file budget allows. Short lists share files. The client reads the first file number from the term dictionary along with the candidate count when you search. With `"auto"`, a search for a long text first reads at most six dictionary files, because browsers open about six HTTP/1.1 connections to a host. It reads the others only if every term found so far has more rows than one batch, because a rarer term can then save several reads. SDB checks the full text of every candidate, so the results stay the same. You cannot combine `postingRows` with `select` or `document`.

Without a limit, SDB reads up to 32 batches in parallel. For a page or a search with a limit, it uses buffered rows first, then reads one batch. If it still needs matches, it doubles the number of parallel reads up to 32. This can fetch extra rows. The cursor keeps them for the next page.

For automatic and manual batches, SDB reserves the column name `sdb_rank` for ordering. When you specify `where`, SDB skips batches that contain none of the requested values. A query with few matches may still scan every candidate batch. Reading every page can transfer more bytes than a single search on an unsplit index. See the [pagination example](../guides/tables.md#paginate-substring-matches).

### Cancel a search when the input changes

Parquet `contains()` accepts an `AbortSignal` in the search options, including on `page()` and `preload()`. Call `abort()` on the previous controller when the input changes.

```ts
let active: AbortController | undefined

async function find(text: string) {
  active?.abort()
  active = new AbortController()
  const { signal } = active
  try {
    return await db.items.search.page(text, { limit: 20, signal })
  } catch (error) {
    if (!signal.aborted) throw error
  }
}
```

A cancelled search rejects with `signal.reason`. A shared HTTP request continues while another search needs the file. You can retry a cancelled page with the same cursor and a fresh signal.

### Filters

Specify a single text column in `filterBy` to filter queries with `where`. Passing an array of values matches any of them.

```ts
await db.items.search("speaker", { where: { category: ["audio", "accessories"] } })
```

### Case and character width

By default (`normalize: ["nfkc", "lowercase"]`), `contains`, `inverted`, and `prefix` ignore letter case and full-width/half-width differences (`SPEAKER` matches `"Speaker"`). Returned rows preserve the original text. Pass `normalize: []` to match exact characters.

| Value | Description |
|---|---|
| `"nfkc"` | Unicode NFKC normalization (e.g., full-width and half-width forms, `①` and `1`, `㈱` and `(株)`) |
| `"lowercase"` | Case-insensitive matching |

- `exact` always matches values without normalization.
- Terms returned by `inverted`'s `terms()` are already normalized; normalize any text you compare against them in the same way.

### How text is split

`contains` and `inverted` index text by splitting it into overlapping n-grams via `tokenize`:

| Value | Tokenization | When to use |
|---|---|---|
| `"bigram"` (default) | 2-character sliding window | Supports 2-character queries |
| `"trigram"` | 3-character sliding window | Large tables where 2-character tokens match too many rows; `contains` queries then require at least 3 characters |

When a single document is split across multiple rows, specify its identifier column in `document`.

If you fall back to `contains` only when an exact lookup returns nothing, call `db.items.search.preload(text)` in parallel with the exact lookup to reduce latency.

### Return only some columns

With `select`, `contains` stores and returns only the specified columns (e.g., `contains("body", { select: ["id"] })`), reducing index size when you only need IDs or fetch full text elsewhere.

Add `position` to include the 0-based character offset of the first match under the given property name. For example, `contains("title", { select: ["id"], position: "at" })` returns `{ id: "001", at: 0 }` for a match at the start of the title.

- The searched column cannot appear in `select`.
- Cannot be combined with `filterBy`, `document`, `layout.dictionary`, or `preload`.
- `position` counts characters after `normalize` transforms the text, so do not use it to slice the unnormalized string.

### Fuzzy and geospatial options

- **`inverted(column, { access })`**: Tunes query latency and partitioning without changing results (see [Fuzzy search](../guides/similar.md) for usage):
  - `termsPerQuery`: Expected number of terms per query (default: `8`).
  - `readAhead`: When `true`, `terms(text)` speculatively fetches postings when at most `termsPerQuery` terms match (default: `false`).
  - `unfilteredDf`: Maximum document frequency of terms queried without `where`; higher-frequency terms exceeding one read are split by `filterBy` (default: `1`, requires `filterBy`).
- **`covers(column, { level })`**: Sets the spatial grid resolution from `1` to `15` (default: `15`; smaller values produce larger cells). See [Geospatial search](../guides/places.md).

### How files are split

`layout` overrides how Parquet index files are partitioned and compressed without changing query results. SDB selects defaults from the host limits and data size; set `layout` manually only when [`sdb optimize`](../guides/optimize.md) recommends it.

| Setting | Functions | Description |
|---|---|---|
| `buckets` | All except `all` and `query` | Number of partitions; more buckets reduce bytes per query at the cost of more files |
| `zstdLevel` | All | Zstandard compression level (`1` to `22`) |
| `fileList` | `prefix` | How the partition directory is stored: `"whole"` (single file) or `"paged"` (split across files) |

For `contains` and `inverted`, configure term dictionaries (`dictionary`) and posting tables (`postings`) separately:

```ts
inverted("title", { layout: { dictionary: { buckets: 4 }, postings: { zstdLevel: 9 } } })
```

## Full-text search with Pagefind

`pagefind()` from `static-db-builder/engine/pagefind` builds a [Pagefind](https://pagefind.app/) full-text index ranked by relevance. For setup and browser usage, see [Full-text search](../guides/articles.md).

| Setting | Description |
|---|---|
| `fields` | Text columns to index (must not contain `null`). Required |
| `select` | Columns returned in `hit.row` |
| `filterBy` | Columns available for `where` filtering |
| `language` | Text language (e.g., `"en"`, `"ja"`, or `japanese()` from `static-db-builder/engine/pagefind/japanese`) |
| `ranking` | Optional Pagefind ranking weights (`termFrequency`, `termSimilarity`, `pageLength`, `termSaturation`) |

`japanese(options)` from `static-db-builder/engine/pagefind/japanese` adds Japanese spelling-variant normalization at build time (requires `kuromojin`):

| Option | Description | Default |
|---|---|---|
| `aliases` | Map from terms in articles to additional query aliases (`{ "Queria": ["クエリア"] }`) | None |
| `readings` | Match kanji words by their kana readings | `true` |

## Conditions of query()

Basic filter syntax is in [Search with any condition](../guides/tables.md#search-with-any-condition). Additional operators and rules:

| Condition | Syntax |
|---|---|
| Case- and width-sensitive text match | `{ contains: "Speaker", normalize: [] }` |
| Match condition or `null` | `{ gte: 100, orNull: true }` |
| List contains a value | `{ has: "audio" }` |
| List contains any of the values | `{ hasSome: ["audio", "video"] }` |
| List contains all of the values | `{ hasEvery: ["audio", "video"] }` |

- Rows with `null` match only `null` or conditions with `orNull: true` (`{ not: "audio" }` also excludes `null`).
- Use `orNull: true` when `null` means unbounded or unknown (e.g., `{ max_age: { gte: 30, orNull: true } }`).
- Sort by multiple columns with `orderBy: [{ category: "asc" }, { price: "desc" }]`. `null` values sort last in both directions. Without `orderBy`, rows follow the config's `order`.
- Without `limit`, all matching rows are returned.
- List columns support `has`, `hasSome`, `hasEvery`, `null`, and `{ not: null }`, and cannot be used in `orderBy`.
- Passing `undefined` as a condition value throws an error; omit the key from `where` instead.

## Behavior of sql()

Basic usage is in [Aggregate and join with SQL](../guides/tables.md#aggregate-and-join-with-sql).

- Supported SQL syntax is documented in the [Squirreling README](https://github.com/hyparam/squirreling).
- Interpolated values such as `${max}` are bound as parameters rather than concatenated into SQL, so user input can be passed safely.
- Pass a type parameter to type the result: `db.sql<Type>`.
- Integer counts and sums are returned as `number`; totals exceeding $2^{53}$ lose precision.
- `null` values sort last.

## Look up many values at once

Use `many()` on an `exact()` index to look up multiple keys with fewer reads than individual calls:

```ts
const rows = await db.items.byId.many(["a1", "a2", "b7"])
```

- Returned rows are not ordered by the input array; inspect the key column to match them.
- Missing keys are omitted, and duplicate keys in the input are deduplicated so their rows are returned once.
- Supported by `exact()` from both `engine/parquet` and `engine/sstable`.

## Look up keys in one sorted file

`exact()` from `static-db-builder/engine/sstable` stores all rows in a single sorted file and reads only the needed byte ranges. Because file count stays constant regardless of row count, it lowers write costs for large, frequently updated tables.

This engine is experimental and requires [hosts supporting HTTP Range requests](hosts.md#limits).

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/sstable"

indexes: { items: { byId: exact("id") } },
```

```ts
const rows = await db.items.byId("a1")
```

- The key column must be text or integers without `null` values.
- Order among rows with the same key is unspecified.
- The first lookup reads the block index before subsequent lookups become cheaper. On large tables the index is split into pages, so the first lookup makes one more request, and each lookup reads only the pages it needs. In a long-running search API where data updates without restarting, call `createClient` per request with a shared [`memory`](client.md#reuse-a-version-between-requests) `Map` (reusing a single `db` instance is suitable only for static bundled apps or short-lived scripts).
- Queries on the same `db` (including concurrent lookups) read and decode each recently accessed block only once.
- On Cloudflare Workers, enable [`nodejs_compat`](https://developers.cloudflare.com/workers/runtime-apis/nodejs/) to reduce CPU time by using the runtime’s native Zstandard decoder. SDB uses a JavaScript decoder in browsers and when the flag is off.
- Pass `{ zstdLevel }` (`1` to `19`, default `3`) to tune Zstandard compression.
- For tables with large rows, set [`limits.maxReadBytes`](config.md) to at least the largest row size.
- When passing custom `files` to `createClient`, also pass `range`.
- The file format may change between releases; rebuild the index when it does.

## Find the nearest vectors

`nearest()` from `static-db-builder/engine/vector` returns the closest rows to a query vector (an array of numbers of fixed length across all rows), ordered nearest first.

This engine is experimental and requires [hosts supporting HTTP Range requests](hosts.md#limits).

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

To find rows similar to an existing row, look it up first (for example via `exact()`) and pass its vector—the first hit will be the row itself at distance `0`.

| Setting | Description | Default |
|---|---|---|
| `metric` | Distance metric: `"cosine"` (direction only) or `"euclidean"` (straight-line distance) | `"cosine"` |

- The first query reads all vectors; check transfer size if you have many rows or high-dimensional vectors.
- Pass `{ limit }` at query time to control result count (default: `10`).
- Vectors are stored as 32-bit floats.
- The build fails if any row has a missing vector, mismatched length, or `null`, `NaN`, or infinite components (and for `"cosine"`, an all-zero vector).
- The file format may change between releases; rebuild the index when it does.

## Query a table with SQL

`sqlite()` from `static-db-builder/engine/sqlite` compiles a table into a [SQLite](https://www.sqlite.org/) file and reads only the required pages per query, making it suitable for ad-hoc filter combinations on large tables.

This engine is experimental and requires [hosts supporting HTTP Range requests](hosts.md#limits).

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

Install `@journeyapps/wa-sqlite` in your app:

```sh
npm install @journeyapps/wa-sqlite
```

In Node.js and Cloudflare Workers, load the WASM binary via `useWasm()` before the first query:

```ts
// Node.js
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { useWasm } from "static-db-builder/engine/sqlite/client"

const file = createRequire(import.meta.url).resolve("@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm")
useWasm(await readFile(file))
```

```ts
// Cloudflare Workers (Wrangler bundles the WASM module)
import wasm from "@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"
import { useWasm } from "static-db-builder/engine/sqlite/client"

useWasm(wasm)
```

In browsers, `useWasm()` is normally unnecessary. If the WASM asset cannot be located automatically, fetch and pass it manually: `useWasm(await (await fetch(url)).arrayBuffer())`.

### Options and SQL notes

| Setting | Description |
|---|---|
| `indexes` | Optional list of SQLite index column tuples, e.g., `[["prefecture_code", "end_date"], ["subsidy_id"]]`. Place the most common query pattern first—rows are clustered in that order to reduce page reads |

- Always bind user input via `?` placeholders. Executing untrusted SQL can read other open tables in the app.
- Use the configured table name in SQL. Each statement can query one table (no cross-table joins) and is read-only.
- Queries fail if they read more than `4 MiB` by default. Add a covering index or override the per-query limit via the third argument (`{ maxReadBytes }`). This per-query limit is separate from [`config.limits.maxReadBytes`](config.md) (which defaults to `64 KiB` and governs build-time Parquet/SSTable sizing).
- Supported column types are integers, text, floating-point numbers, and booleans (stored as `0`/`1`). Exclude unsupported column types with top-level `select`.
- In a long-running search API where data updates without restarting, call `createClient` per request with a shared [`memory`](client.md#reuse-a-version-between-requests) `Map` to cache pages across requests (reusing a single `db` instance is suitable only for static bundled apps or short-lived scripts).
- On Cloudflare Workers, use a paid plan; the free plan's 10 ms CPU limit may be insufficient.

## Read a range of an array

`grid()` from `static-db-builder/engine/zarr` reads slices of numeric values from a multidimensional grid (such as elevation, population meshes, or spatiotemporal arrays). Each row represents one grid cell, with non-negative integer coordinate columns listed in `axes` and the value column as the first argument.

This engine is experimental.

```ts
// sdb.config.ts
import { grid } from "static-db-builder/engine/zarr"

indexes: {
  meshes: { population: grid("population", { axes: ["y", "x"] }) },
},
```

```ts
// Rows 100..199 and columns 40..79
const { shape, data } = await db.meshes.population([100, 200], [40, 80])
// shape: [100, 40], data: Float32Array of 4,000 values in row-major order
```

To derive integer grid coordinates from latitude and longitude, use [`views()`](../guides/sources.md#make-tables-with-sql) in `sdb.config.ts` and apply the same formula when querying:

```ts
// sdb.config.ts (0.01° cells starting at 20°N, 122°E)
source: views(parquet({ points: "points.parquet" }), {
  meshes: `select floor((latitude - 20) / 0.01)::integer as y, floor((longitude - 122) / 0.01)::integer as x,
      sum(population)::float as population
    from points group by all`,
}),
```

```ts
const cell = (lat: number, lon: number) =>
  [Math.floor((lat - 20) / 0.01), Math.floor((lon - 122) / 0.01)] as const
const [south, west] = cell(35.6, 139.7)
const [north, east] = cell(35.7, 139.8)
const { shape, data } = await db.meshes.population([south, north + 1], [west, east + 1])
```

| Setting | Description | Default |
|---|---|---|
| `axes` | Coordinate columns for each axis | Required |
| `chunks` | Chunk size (cells per file) along each axis | Chosen by the build |
| `maxCells` | Max cells readable in one query; exceeding it throws before reading | `4_194_304` (16 MiB) |

- Missing and out-of-bounds cells return `NaN`. Values are stored as 32-bit floats.
- The build fails on duplicate coordinates, negative coordinates, or `null` values/coordinates.
- Without `chunks`, the build compresses samples of the table and picks a size of about 41 KB per file, so that neither a single cell nor a wide slice takes much longer than it has to. If the host allows too few files, chunks grow until they fit. Set `chunks` when most queries have the same shape, such as `[365, 16, 16]` for a year of values at one place. See [the measurements](https://github.com/udus122/static-db-builder/blob/main/benchmarks/zarr/README.md).
- If you set `chunks` and the file count exceeds the host limit, increase them (empty chunks are omitted).
- Data is stored in [Zarr](https://zarr.dev/) v3 format under `zarr/<table>/<search>/` and can be read by standard Zarr libraries.

## Read tiles from PMTiles archives

`pmtiles()` from `static-db-builder/engine/pmtiles` serves individual tiles from [PMTiles](https://docs.protomaps.com/pmtiles/) archives (such as vector maps, terrain, or routing graphs). Requires [hosts supporting HTTP Range requests](hosts.md#limits).

Each row in the source table represents one PMTiles archive (for example, `name` for the tileset key and `file` for the path or URL):

```ts
// sdb.config.ts
import { pmtiles } from "static-db-builder/engine/pmtiles"

indexes: {
  tilesets: { tiles: pmtiles("name", { file: "file", from: "https://example.com/tiles/" }) },
},
```

Pass the returned source to `PMTiles` from the [pmtiles](https://www.npmjs.com/package/pmtiles) package:

```ts
import { PMTiles } from "pmtiles"

const roads = new PMTiles(db.tilesets.tiles("roads"))
const tile = await roads.getZxy(12, 3638, 1612)
```

| Setting | Description |
|---|---|
| `file` | Column containing the archive path or URL. Required |
| `from` | Base folder or URL for relative paths in `file` |
| `sha256` | Column containing expected SHA-256 digests; the build fails on mismatch |
| `metadata` | Expected PMTiles metadata key-values (e.g., `{ spec: "my-tiles/1" }`); checked at both build time and client open |

- Every version stores a copy of all archives; [prune old versions](../guides/deploy.md) if archives are large.
- On servers, pass a shared cache across requests (`new PMTiles(source, cache)`) to avoid redundant header reads.
- When passing custom `files` to `createClient`, also pass `range`.
