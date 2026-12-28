---
description: A list to choose the right function for what you want to search, with measurements on a large table.
sidebar:
  order: 11
---

# Engine comparison

SDB has several file formats for different kinds of search. A file format and the way to read it are together called an engine. When you import a search function in `sdb.config.ts`, SDB uses the engine of that function.

If you are not sure, use `static-db-builder/engine/parquet`. It supports many kinds of search and works wherever you put the index.

## Choose by what you search for

These work wherever you put the index:

| What you search for | Function | Engine |
|---|---|---|
| An ID or a code | [`exact()`](tables.md) | `parquet` |
| The start or part of a name | [`prefix()`, `contains()`](tables.md) | `parquet` |
| A name written slightly differently | [`inverted()`](similar.md) | `parquet` |
| Any condition, such as a price range (small tables) | [`query()`, `sql()`](tables.md#search-with-any-condition) | `parquet` |
| The area that contains a point | [`covers()`](places.md) | `parquet` |
| Places near a point | [`exact()` with cells](places.md#find-the-nearest-places) | `parquet` |
| Things linked to each other | [`exact()` and `many()`](graph.md) | `parquet` or `sstable` |
| Words in articles | [`pagefind()`](articles.md) | `pagefind` |
| A range of data on a grid | [`grid()`](../reference/search.md#read-a-range-of-an-array) | `zarr` (experimental) |

These need a place that can serve part of a file:

| What you search for | Function | Engine |
|---|---|---|
| An ID or a code (large tables that you update often) | [`exact()`](../reference/search.md#look-up-keys-in-one-sorted-file) | `sstable` (experimental) |
| Any condition (large tables) | [`sqlite()`](../reference/search.md#query-a-table-with-sql) | `sqlite` (experimental) |
| Things with a similar meaning or similar numbers | [`nearest()`](../reference/search.md#find-the-nearest-vectors) | `vector` (experimental) |
| Map tiles | [`pmtiles()`](../reference/search.md#read-tiles-from-pmtiles-archives) | `pmtiles` |

The searches in the second table work on Amazon S3, Google Cloud Storage, and Cloudflare R2. On your own server, they work in a folder with `versioned: true` in `local()`.

They also work on static hosting that can serve part of a file, such as GitHub Pages. Write `host: { ...local(), range: true }`. The build stops if the place you chose does not support them.

Experimental engines may change in any release, including the file format and how you use them.

One table can have searches from different engines. Their files are switched together, so all searches use the same data.

## Two ways to search by ID

Both the Parquet and the sstable engine have `exact()`. They return the same rows, but build the files differently.

- Parquet splits the rows into many small files, and reads one of them.
- sstable puts the rows in one file, and reads part of it.

Many storage services charge for each file you write. If you update a large table often, sstable costs less because it writes fewer files. [Design](../design.md) has the measurements.

## Three ways to search with any condition

| | `query()` | `sql()` | `sqlite()` |
|---|---|---|---|
| How you write conditions | An object | SQL | SQL |
| What the first search reads | The whole table | The whole of each table it uses | Only the parts it needs |
| Joining tables | No | Yes | No |
| Package to add | None | `squirreling` | `@journeyapps/wa-sqlite` |

Use `query()` for a small table. When the table is too large to download, use `sqlite()`, and add SQLite indexes for the conditions you use often.

### Measurements on a large table

We put a table of 5.82 million companies with 8 columns in a SQLite file, and searched it from Node.js. The file was on the same machine and had two SQLite indexes.

| Query | Reads | Amount read |
|---|---|---|
| One company by its number | 4 | 64 KiB |
| First 20 companies of one city and one type | 9 | 144 KiB |
| Count of the companies of one city and one type (about 78,000) | 15 | 1.4 MiB |
| 20 newest companies of one city (no index fits the order) | Stops at the limit of 4 MiB | |

The first search also opens the file, which takes 3 more reads and 48 KiB.

The number of reads decides most of the time. From Cloudflare Workers, one read of a file in R2 took about 25 ms. The client remembers the parts it has read, so running the same search again reads nothing. On a server, keep using one client, or pass [`memory`](../reference/client.md#reuse-a-version-between-requests) to `createClient`.

A Parquet file of the same table (compressed with zstd) differs like this:

| | SQLite | Parquet |
|---|---|---|
| File size | 745 MB | 93 MB |
| Count by prefecture | No index fits, so it stops at the limit of 4 MiB | Reads about 1 MB |

SQLite suits getting a few rows, and Parquet suits totals over the whole table. If you mostly calculate totals, do not use SDB. Read Parquet or Iceberg tables directly with a tool such as DuckDB.

## Static database patterns

[staticdatabase.org](https://staticdatabase.org/patterns/) explains static databases in eight patterns. These are the SDB functions for each.

| Pattern | Functions | What they cannot do |
|---|---|---|
| Table | `exact()`, `prefix()`, `contains()`, `query()`, `sql()` | `query()` and `sql()` do not suit large tables |
| Database file | `sqlite()` (experimental) | Join tables, or calculate totals over a large table |
| Key-value | `exact()` | |
| Full-text search | `pagefind()` for articles, `contains()` and `inverted()` for short text | Combine words and vectors in one search |
| Vector | `nearest()` (experimental) | Read only part of the data. The app downloads and compares all vectors |
| Spatial | `covers()` for areas, `pmtiles()` for tiles | Find what overlaps a range you choose |
| Array | `grid()` (experimental) | Build from anything but a table. Use one row for each point |
| Graph | `exact()` and `many()` | Follow links for hundreds of steps. For routes on roads, use [Routes](https://github.com/queria-io/routes) |

## Configs of real APIs

The source code of these APIs is public, so you can use each `sdb.config.ts` as an example.

| API | What it searches | Engine | Where the index is |
|---|---|---|---|
| [Company Resolver](https://github.com/queria-io/company-resolver/blob/main/worker/sdb.config.ts) | Companies by name, similar name, and corporate number | `parquet` | Workers static assets or R2 |
| [Geocoder](https://github.com/queria-io/geocoder/blob/main/worker/sdb.config.ts) | Parcels, towns, and house numbers by area code | `sstable` | R2 |
| [Places](https://github.com/queria-io/places/blob/main/worker/sdb.config.ts) | Place names while the user types, and places near a point | `parquet` | R2 |
| [Routes](https://github.com/queria-io/routes/blob/main/worker/sdb.config.ts) | Tiles of a road network | `pmtiles` | R2 |
| [Analytics](https://github.com/queria-io/analytics/blob/main/sdb.config.ts) | Population and facilities by grid cell | `sstable` and `parquet` | R2 |
| [Deflator](https://github.com/queria-io/deflator/blob/main/worker/sdb.config.ts) | Price indexes by series and area | `parquet` | Workers static assets |
