---
description: Complete list of import paths and exported types in static-db-builder.
sidebar:
  order: 9
---

# Entry points

These are all public import paths of `static-db-builder`. Do not import other internal files from the package, as they may change in any release.

## For the config

Import these in `sdb.config.ts`, `benchmarks/`, and `workloads/`. Do not import them in client bundles, except host plugins passed to [`from`](client.md#read-from-cloud-storage-on-a-server) on a server (such as `r2()` and `s3()`).

| Import from | Exports |
|---|---|
| `static-db-builder/config` | `defineConfig`, `defineBenchmark`, `defineWorkload`, `httpPublished`. See [Configuration](config.md), [Benchmarks](../guides/benchmark.md), [Optimizing settings](../guides/optimize.md), and [Testing search results](../guides/check.md#compare-with-an-index-that-you-choose) |
| `static-db-builder/source/csv` | `csv`. See [Source data](config.md#source-data) |
| `static-db-builder/source/parquet` | `parquet`. See [Source data](config.md#source-data) |
| `static-db-builder/source/folder` | `folder`. See [Source data](config.md#source-data) |
| `static-db-builder/source/fdl` | `fdl`. See [Source data](config.md#source-data) |
| `static-db-builder/source/views` | `views`. See [Source data](config.md#source-data) |
| `static-db-builder/engine/parquet` | `exact`, `prefix`, `contains`, `inverted`, `covers`, `all`, `query`, `sql`. See [Search functions](search.md) |
| `static-db-builder/engine/pagefind` | `pagefind`. See [Full-text search](../guides/articles.md) |
| `static-db-builder/engine/pagefind/japanese` | `japanese`. See [Match Japanese spelling variants](../guides/articles.md#match-japanese-spelling-variants) |
| `static-db-builder/engine/sstable` | Single-file `exact`. See [Look up keys in one sorted file](search.md#look-up-keys-in-one-sorted-file) |
| `static-db-builder/engine/pmtiles` | `pmtiles`. See [Read tiles from PMTiles archives](search.md#read-tiles-from-pmtiles-archives) |
| `static-db-builder/engine/sqlite` | `sqlite`. See [Query a table with SQL](search.md#query-a-table-with-sql) |
| `static-db-builder/engine/vector` | `nearest`. See [Find the nearest vectors](search.md#find-the-nearest-vectors) |
| `static-db-builder/engine/zarr` | `grid`. See [Read a range of an array](search.md#read-a-range-of-an-array) |
| `static-db-builder/host/local` | `local`. See [Hosts](hosts.md) |
| `static-db-builder/host/workers-assets` | `workersAssets`. See [Hosts](hosts.md) |
| `static-db-builder/host/s3` | `s3`. See [Hosts](hosts.md) |
| `static-db-builder/host/gcs` | `gcs`. See [Hosts](hosts.md) |
| `static-db-builder/host/r2` | `r2`. See [Hosts](hosts.md) |
| `static-db-builder/host/object-storage` | `objectStorage`. See [Hosts](hosts.md) |
| `static-db-builder/preset/data-folder` | `dataFolder`. See [Search every file in a folder](../guides/sources.md#search-every-file-in-a-folder) |

## For the app

| Import from | Exports |
|---|---|
| `static-db-builder/client` | `createClient`, `loadManifest`, `SdbError`. See [Client API](client.md) |

The paths below are imported by `sdb.generated.ts`. You only need to import them directly to call SQLite's `useWasm()` or when [declaring columns in code](internals.md#declare-columns-in-code). None of them bundles DuckDB.

| Import from | Exports |
|---|---|
| `static-db-builder` | `table` and column constructors (`text()`, `integer()`, etc.) |
| `static-db-builder/engine/parquet/client` | Parquet engine client functions for manual schema declarations |
| `static-db-builder/engine/parquet/sql` | `sql()` client runtime (bundles [Squirreling](https://github.com/hyparam/squirreling)) |
| `static-db-builder/engine/pagefind/client` | Pagefind client runtime |
| `static-db-builder/engine/pmtiles/client` | PMTiles client runtime |
| `static-db-builder/engine/sstable/client` | Single-file `exact` client runtime |
| `static-db-builder/engine/sqlite/client` | SQLite client runtime and `useWasm()` |
| `static-db-builder/engine/vector/client` | Vector nearest-neighbor client runtime |
| `static-db-builder/engine/zarr/client` | Zarr grid slice client runtime |

## For scripts and plugins

| Import from | Exports |
|---|---|
| `static-db-builder/build` | `buildProject`, `describeSource`, and source plugin types. See [Build from a script](scripts.md#build-from-a-script) and [Source plugins](plugins.md#source-plugins) |
| `static-db-builder/check` | Read counting and comparison helpers. See [Count and compare reads](scripts.md#count-and-compare-reads) |
| `static-db-builder/audit` | Index file audit helpers. See [Check the files of an index](scripts.md#check-the-files-of-an-index) |
| `static-db-builder/plugin` | `separate`, `callOf`, `logicalOf`, and engine plugin types. See [Engine plugins](plugins.md#engine-plugins) |
| `static-db-builder/engine/parquet/internals` | Internal Parquet engine APIs (may change in any release). See [Low-level table declarations](internals.md#low-level-table-declarations) |

## Types

Function parameters and return values are inferred automatically, so you rarely need to import these types explicitly.

### Core, config, build, and plugin types

| Type | Import from | Description |
|---|---|---|
| `Config`, `ConfigPlugin`, `PluginConfig`, `ProjectConfig` | `static-db-builder/config` | Config object, [config plugin](plugins.md#config-plugins), plugin return type, and resolved config |
| `Benchmark`, `Metric`, `Workload`, `WorkloadMetric` | `static-db-builder/config` | Arguments and metric names for `defineBenchmark()` and `defineWorkload()` |
| `HostPlugin`, `EnginePlugin`, `SearchSetting` | `static-db-builder/config` | [Host plugin](plugins.md#host-plugins), [engine plugin](plugins.md#engine-plugins), and search function return type |
| `Client`, `Manifest`, `ClientOptions`, `SdbErrorCode` | `static-db-builder/client` | `createClient()` return type, [manifest](client.md#manifest), [client options](client.md#options), and error codes |
| `InferRow`, `Table`, `Column`, `LogicalSchema`, `LogicalColumn` | `static-db-builder` | Row inference (`InferRow<typeof articles>`), declared tables/columns, and plain-data column schemas |
| `Check`, `SearchCheck`, `Published` | `static-db-builder/build` | `check` config, comparison config, and `reference` return type |
| `Source`, `SourcePlugin`, `SourceSnapshot`, `SourceTable`, `EngineBuild` | `static-db-builder/build` | Low-level `source`, [source plugin](plugins.md#source-plugins), snapshot types, and paired `Engine` + `EngineBuilder` |
| `PluginSettings`, `PluginInput`, `PluginOutput` | `static-db-builder/plugin` | `validate()` input and `compile()` input/output |
| `AlternativesInput`, `Alternative`, `SettingCode` | `static-db-builder/plugin` | `alternatives()` input/item and `callOf()` return type |
| `SeparateIndex`, `SearchIndex`, `Engine`, `EngineBuilder`, `OpenContext`, `WriteContext`, `Written` | `static-db-builder/plugin` | Engine plugin building blocks. See [Engine plugins](plugins.md#fields) |

### Engine setting and client types

| Type | Import from | Description |
|---|---|---|
| `ParquetSetting`, `ContainsSettings`, `InvertedSettings` | `static-db-builder/engine/parquet` | Parquet search setting and option types |
| `Query`, `Where`, `OrderBy`, `Term`, `TermMatch`, `TermAccess`, `Point` | `static-db-builder/engine/parquet/client` | [`query()`](../guides/tables.md#search-with-any-condition), [`inverted()`](../guides/similar.md), and [`covers()`](../guides/places.md) client types |
| `SqlValue` | `static-db-builder/engine/parquet/sql` | Value embeddable in `db.sql` |
| `PagefindSetting`, `PagefindSettings` | `static-db-builder/engine/pagefind` | Pagefind search setting and options |
| `JapaneseSettings` | `static-db-builder/engine/pagefind/japanese` | Options for `japanese()` |
| `SstableSetting` | `static-db-builder/engine/sstable` | SSTable `exact()` setting |
| `PmtilesSetting`, `PmtilesOptions` | `static-db-builder/engine/pmtiles` | PMTiles setting and options |
| `PmtilesSource` | `static-db-builder/engine/pmtiles/client` | Return value of a `pmtiles()` lookup passed to `new PMTiles()` |
| `SqliteSetting`, `SqliteOptions` | `static-db-builder/engine/sqlite` | SQLite setting and options |
| `Sql`, `SqlOptions` | `static-db-builder/engine/sqlite/client` | `sqlite()` query function and its third argument |
| `VectorSetting`, `NearestOptions` | `static-db-builder/engine/vector` | Vector `nearest()` setting and options |
| `Hit` | `static-db-builder/engine/vector/client` | Single result returned by `nearest()` |
| `ZarrSetting`, `GridOptions` | `static-db-builder/engine/zarr` | Zarr `grid()` setting and options |
| `Read`, `Window` | `static-db-builder/engine/zarr/client` | `grid()` query function and its result |

Some entry points also export undocumented internal symbols (such as `enginePlugin`) used by SDB itself; these may change in any release. See [Compatibility](compatibility.md) for stability guarantees.
