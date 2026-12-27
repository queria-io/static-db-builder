---
description: Which search and file format to use for your data, with measured sizes and reads.
sidebar:
  order: 1
---

# Choose an engine

An engine decides the file format of an index and how your app reads it. You choose one by importing its search function in `sdb.config.ts`. One table can have searches from several engines.

Start with `static-db-builder/engine/parquet`. It covers most table searches and works on every host. Use another engine when this table points to it.

| What you search by | Write this | Engine | Where the index can go |
|---|---|---|---|
| An ID or a code | `exact()` | `parquet` | Any host |
| The start or part of a name | `prefix()`, `contains()` | `parquet` | Any host |
| A name that may be spelled differently | [`inverted()`](similar.md) | `parquet` | Any host |
| A point, to find the area around it | [`covers()`](places.md) | `parquet` | Any host |
| A point, to find the places nearest to it | [`exact()` with cells](places.md#find-the-nearest-places) | `parquet` | Any host |
| Any condition, on a table small enough to download | [`query()`, `sql()`](tables.md#search-with-any-condition) | `parquet` | Any host |
| Words in articles | [`pagefind()`](articles.md) | `pagefind` | Any host |
| An ID, in a large table that you deploy often | [`exact()`](../reference/search.md#look-up-keys-in-one-sorted-file) | `sstable` (experimental) | Cloud storage |
| Any condition, on a table too large to download | [`sqlite()`](../reference/search.md#query-a-table-with-sql) | `sqlite` (experimental) | Cloud storage |
| Similar meaning or similar numbers | [`nearest()`](../reference/search.md#find-the-nearest-vectors) | `vector` (experimental) | Cloud storage |
| A range of cells on a grid | [`grid()`](../reference/search.md#read-a-range-of-an-array) | `zarr` (experimental) | Any host |
| The position of a map tile | [`pmtiles()`](../reference/search.md#read-tiles-from-pmtiles-archives) | `pmtiles` | Cloud storage |
| Links between things | [`exact()` and `many()`](graph.md) | `parquet` or `sstable` | Depends on the engine |

- "Cloud storage" means a host that serves part of a file, such as `s3()`, `gcs()`, or `r2()`. A folder on a server with `versioned: true` also works. The build stops when the host cannot do this.
- Experimental engines can change in any release, including their file format.
- To compare engines on your own data, see [Compare search settings](benchmark.md).

## Static database patterns

Static databases follow [eight patterns](https://staticdatabase.org/patterns/), grouped by how you search the data. These functions build each of them.

| Pattern | Functions | Limits |
|---|---|---|
| Table | `exact()`, `prefix()`, `contains()`, `query()`, `sql()` | `query()` and `sql()` read whole tables, so they suit small ones |
| Database file | `sqlite()` (experimental) | A query reads one table, and totals over a large table stop at the read limit |
| Key-value | `exact()` of the Parquet engine, or of the sstable engine (experimental) | |
| Full-text search | `pagefind()` for articles, `contains()` and `inverted()` for short text such as names | No search that combines words and vectors |
| Vector | `nearest()` (experimental) | Compares every vector, so the app downloads all of them |
| Spatial | `covers()` for areas, `pmtiles()` for tiles | No search for features that overlap an area you choose. For the nearest places, [look up cells](places.md#find-the-nearest-places) |
| Array | `grid()` (experimental) | Built from a table with one row for each cell |
| Graph | `exact()` and `many()` | For answers a few steps away. For routes on roads, use [Routes](https://github.com/queria-io/routes) |

To combine patterns, add several searches to one table. SDB builds and switches their files together, so every search uses the same version of the data.

## Look up rows by ID

`exact()` of the Parquet engine splits the rows into many small files and reads one of them for each search. `exact()` of the sstable engine writes one file and reads part of it.

Both return the same rows. The sstable engine writes far fewer files, which matters when the storage service charges for each write and you deploy often. [Design](../design.md) has the measurements.

## Search with any condition

There are three ways to let your app choose the conditions when it searches.

| | `query()` | `sql()` | `sqlite()` |
|---|---|---|---|
| How you write the condition | Object, checked by TypeScript | SQL | SQL |
| What the first search reads | The whole table | The whole tables | The parts of the file that the query needs |
| Join tables | No | Yes | No |
| Extra package in your app | None | `squirreling` | `@journeyapps/wa-sqlite` |

Use `query()` while the table is small. When the table is too large to download, use `sqlite()` and add an index for the conditions you expect.

### SQLite and Parquet on a large table

These numbers are from a table of 5.82 million companies with 8 columns, measured in Node.js with the files on the same machine. The SQLite file has two indexes.

| | SQLite | Parquet (zstd) |
|---|---|---|
| File size | 745 MB | 93 MB |
| Count the rows of every prefecture | Stops at the limit of 4 MiB, because no index helps | Reads about 1 MB |

| Query on the SQLite file | Reads | Amount |
|---|---|---|
| One company by its number | 4 | 64 KiB |
| First 20 companies of one city and one type | 9 | 144 KiB |
| Count of the companies of one city and one type (about 78,000 rows) | 15 | 1.4 MiB |
| 20 newest companies of one city, with no index for the order | Stops at the limit of 4 MiB | |

The first query also opens the file, which adds 3 reads and 48 KiB.

The time of a query is mostly the number of reads. On Cloudflare Workers with the file in R2, one read took about 25 ms. A client keeps what it has read, so a server that keeps one client, or passes [`memory`](../reference/client.md#reuse-a-version-between-requests) to `createClient`, answers a repeated query without reading.

SQLite returns a few rows from a large file with little reading, as long as an index matches the condition. Parquet is smaller and better for totals over the whole table. For that kind of analysis, read Parquet or Iceberg tables with a tool such as DuckDB instead of building an index.

## Configs of real APIs

The source code of these APIs is public, so you can read each `sdb.config.ts`.

| API | What it searches | Engine | Host |
|---|---|---|---|
| [Company Resolver](https://github.com/queria-io/company-resolver/blob/main/worker/sdb.config.ts) | Companies by name, similar name, and corporate number | `parquet` | Workers static assets or R2 |
| [Geocoder](https://github.com/queria-io/geocoder/blob/main/worker/sdb.config.ts) | Parcels, towns, and house numbers by area code | `sstable` | R2 |
| [Places](https://github.com/queria-io/places/blob/main/worker/sdb.config.ts) | Place names while the user types, and places near a point | `parquet` | R2 |
| [Routes](https://github.com/queria-io/routes/blob/main/worker/sdb.config.ts) | Tiles of a road network | `pmtiles` | R2 |
| [Analytics](https://github.com/queria-io/analytics/blob/main/sdb.config.ts) | Population and facilities by grid cell | `sstable` and `parquet` | R2 |
| [Deflator](https://github.com/queria-io/deflator/blob/main/worker/sdb.config.ts) | Price indexes by series and area | `parquet` | Workers static assets |
