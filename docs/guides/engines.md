---
description: Compare SDB search functions and storage engines, with benchmark measurements on a large table.
sidebar:
  order: 1
---

# Engine comparison

SDB provides multiple storage engines tailored to different search workloads. An engine pairs a file format with the client code that reads it. When you import a search function in `sdb.config.ts`, SDB automatically selects its engine.

If you are not sure where to start, use `static-db-builder/engine/parquet`. It covers most table search patterns and works on any static host.

## Choose by use case

### Engines without HTTP Range requirements

| Use case | Search function | Engine |
|---|---|---|
| Look up by ID or code | [`exact()`](tables.md) | `parquet` |
| Prefix autocomplete or substring matching | [`prefix()`, `contains()`](tables.md) | `parquet` |
| Fuzzy / typo-tolerant name matching | [`inverted()`](similar.md) | `parquet` |
| Arbitrary filters, sorting, or joins (small tables) | [`query()`, `sql()`](tables.md#search-with-any-condition) | `parquet` |
| Point-in-polygon area lookup | [`covers()`](places.md) | `parquet` |
| Nearest places around a point | [`exact()` with grid cells](places.md#find-the-nearest-places) | `parquet` |
| Multi-hop graph traversal | [`exact()` and `many()`](graph.md) | `parquet` or `sstable` |
| Full-text search over articles | [`pagefind()`](articles.md) | `pagefind` |
| Slice a range from a grid array | [`grid()`](../reference/search.md#read-a-range-of-an-array) | `zarr` (experimental) |

### Engines requiring HTTP Range requests

| Use case | Search function | Engine |
|---|---|---|
| Look up by ID or code (large, frequently updated tables) | [`exact()`](../reference/search.md#look-up-keys-in-one-sorted-file) | `sstable` (experimental) |
| Arbitrary SQL queries (large tables) | [`sqlite()`](../reference/search.md#query-a-table-with-sql) | `sqlite` (experimental) |
| Semantic or numeric vector similarity | [`nearest()`](../reference/search.md#find-the-nearest-vectors) | `vector` (experimental) |
| Map or road-network tiles | [`pmtiles()`](../reference/search.md#read-tiles-from-pmtiles-archives) | `pmtiles` |

Engines in the second table require hosting that supports HTTP Range requests. They work out of the box on Amazon S3, Google Cloud Storage, and Cloudflare R2, as well as on your own server using `local()` with `versioned: true`.

They also work on static hosts that support HTTP Range requests, such as GitHub Pages, by configuring `host: { ...local(), range: true }`. If you target a host that does not support Range requests, the build fails with an error.

Experimental engines may change their file format or API in any release.

A single table can combine indexes from multiple engines. SDB publishes and switches all index files atomically, so every query always reads the same version of the data.

## Exact lookup: Parquet vs. sstable

Both `engine/parquet` and `engine/sstable` provide `exact()`. They return the exact same rows, but organize files differently:

- **Parquet** splits rows across many small files and fetches one file per lookup. It works on any static host and has a fast cold-start first query.
- **sstable** packs all rows into a single sorted file and fetches only the needed byte range via HTTP Range requests. It requires far fewer writes on each update, though the first query reads more metadata.

Because cloud object storage charges per write operation, `sstable` is significantly cheaper when you rebuild and upload a large table frequently (for example, 11 writes vs. 32,771 writes on a 5.8M-row table). See [Engine boundaries](../(developers)/design.md#engine-boundaries) for the architectural trade-offs.

## Arbitrary queries: `query()`, `sql()`, and `sqlite()`

| | `query()` | `sql()` | `sqlite()` |
|---|---|---|---|
| Query syntax | Filter object | SQL | SQL |
| Data read on first query | Entire table | Entire referenced tables | Only needed pages |
| Table joins | No | Yes | No |
| Extra dependency | None | `squirreling` | `@journeyapps/wa-sqlite` |

Use `query()` for small tables. When a table is too large to download in full, use `sqlite()` and define SQLite indexes for your common filter and sort columns.

### Large-table benchmark

We built a SQLite index for a table of 5.82 million companies (8 columns, 2 SQLite indexes) and ran queries from Node.js against a local file:

| Query | Reads | Bytes read |
|---|---|---|
| Look up one company by corporate number | 4 | 64 KiB |
| First 20 companies in one city and category | 9 | 144 KiB |
| Count companies in one city and category (~78,000 rows) | 15 | 1.4 MiB |
| 20 newest companies in one city (no index matching sort order) | Stopped at default `maxReadBytes` limit (4 MiB) | — |

SQLite excels at selective lookups returning a small set of rows, while Parquet is better suited for full-table scans and aggregations. If your workload is primarily analytical aggregation over large tables, read Parquet or Iceberg tables directly with a query engine such as DuckDB instead of SDB.

## Static database patterns

[staticdatabase.org](https://staticdatabase.org/patterns/) organizes static databases into eight patterns. Here is how SDB maps to each pattern and its current limitations:

| Pattern | Functions | Limitations |
|---|---|---|
| Table | `exact()`, `prefix()`, `contains()`, `query()`, `sql()` | `query()` and `sql()` download the full table and do not suit large tables |
| Database file | `sqlite()` (experimental) | Single-table queries only (no joins); not for full-table aggregations |
| Key-value | `exact()` | — |
| Full-text search | `pagefind()` for articles; `contains()` and `inverted()` for short strings | No hybrid keyword + vector search yet |
| Vector | `nearest()` (experimental) | Full scan: the client downloads and compares all vectors on the first query |
| Spatial | `covers()` for polygons; `pmtiles()` for tiles | No bounding-box intersection search |
| Array | `grid()` (experimental) | Built from tabular input (one row per grid cell) |
| Graph | `exact()` and `many()` | Not suited to deep paths (hundreds of hops); for road routing, use [Routes](https://github.com/queria-io/routes) |

## Production examples

The following public APIs use SDB in production. You can inspect each `sdb.config.ts` as a reference:

| API | Search workload | Engine | Host |
|---|---|---|---|
| [Company Resolver](https://github.com/queria-io/company-resolver/blob/main/worker/sdb.config.ts) | Companies by name, fuzzy name, and corporate number | `parquet` | Workers static assets or R2 |
| [Geocoder](https://github.com/queria-io/geocoder/blob/main/worker/sdb.config.ts) | Parcels, towns, and house numbers by area code | `sstable` | R2 |
| [Places](https://github.com/queria-io/places/blob/main/worker/sdb.config.ts) | Autocomplete place names and nearby places | `parquet` | R2 |
| [Routes](https://github.com/queria-io/routes/blob/main/worker/sdb.config.ts) | Road-network tiles | `pmtiles` | R2 |
| [Analytics](https://github.com/queria-io/analytics/blob/main/sdb.config.ts) | Population and facilities by grid cell | `sstable` and `parquet` | R2 |
| [Deflator](https://github.com/queria-io/deflator/blob/main/worker/sdb.config.ts) | Price indexes by series and area | `parquet` | Workers static assets |
