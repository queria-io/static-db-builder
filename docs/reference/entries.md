---
description: Every import path of the static-db-builder package, and what each one is for.
sidebar:
  order: 8
---

# Entry points

These are all the paths you can import from `static-db-builder`. Do not import other files of the package, because they may change in any release.

## For the config

Import these in `sdb.config.ts`, `benchmarks/`, and `workloads/`. Do not import them in your app. The exception is what you pass as [`from`](client.md#read-from-cloud-storage-on-a-server) on a server, such as `r2()` and `s3()`.

| Import from | What it has |
|---|---|
| `static-db-builder/config` | `defineConfig`, `defineBenchmark`, `defineWorkload`, and `httpPublished`. See [Configuration](config.md), [Benchmarks](../guides/benchmark.md), [Optimizing settings](../guides/optimize.md), and [Testing search results](../guides/check.md#compare-with-an-index-that-you-choose) |
| `static-db-builder/source/csv` | `csv`. See [Source data](config.md#source-data) |
| `static-db-builder/source/parquet` | `parquet`. See [Source data](config.md#source-data) |
| `static-db-builder/source/folder` | `folder`. See [Source data](config.md#source-data) |
| `static-db-builder/source/fdl` | `fdl`. See [Source data](config.md#source-data) |
| `static-db-builder/source/views` | `views`. See [Source data](config.md#source-data) |
| `static-db-builder/engine/parquet` | `exact`, `prefix`, `contains`, `inverted`, `covers`, `all`, `query`, and `sql`. See [Search functions](search.md) |
| `static-db-builder/engine/pagefind` | `pagefind`. See [Full-text search](../guides/articles.md) |
| `static-db-builder/engine/pagefind/japanese` | `japanese`. See [Match Japanese spelling variants](../guides/articles.md#match-japanese-spelling-variants) |
| `static-db-builder/engine/sstable` | `exact` that searches in one file. See [Look up keys in one sorted file](search.md#look-up-keys-in-one-sorted-file) |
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
| `static-db-builder/preset/data-folder` | `dataFolder`. See [Search every file in a folder](../guides/tables.md#search-every-file-in-a-folder) |

## For the app

| Import from | What it has |
|---|---|
| `static-db-builder/client` | `createClient`, `loadManifest`, and `SdbError`. See [Client API](client.md) |

`sdb.generated.ts` imports the paths below. You import them yourself only to call `useWasm()` of SQLite, or when you [declare columns in code](internals.md#declare-columns-in-code). None of them adds DuckDB to your app.

| Import from | What it has |
|---|---|
| `static-db-builder` | `table` and the column types, such as `text()` and `integer()` |
| `static-db-builder/engine/parquet/client` | The searches of the Parquet engine, for when you declare columns in code |
| `static-db-builder/engine/parquet/sql` | The `sql()` search. It adds [Squirreling](https://github.com/hyparam/squirreling) to your app |
| `static-db-builder/engine/pagefind/client` | The Pagefind search |
| `static-db-builder/engine/pmtiles/client` | The PMTiles search |
| `static-db-builder/engine/sstable/client` | `exact` that searches in one file |
| `static-db-builder/engine/sqlite/client` | The SQLite search, and `useWasm()`, which you call in your app |
| `static-db-builder/engine/vector/client` | The search for the nearest vectors |
| `static-db-builder/engine/zarr/client` | The search that reads a range of an array |

## For scripts and plugins

| Import from | What it has |
|---|---|
| `static-db-builder/incremental` | `buildIncrementalContains` · [Incremental substring search](scripts.md#incremental-substring-search) |
| `static-db-builder/build` | `buildProject` and the types of source plugins. See [Build from a script](scripts.md#build-from-a-script) and [Source plugins](plugins.md#source-plugins) |
| `static-db-builder/check` | Functions that count reads and compare them. See [Count and compare reads](scripts.md#count-and-compare-reads) |
| `static-db-builder/audit` | Functions that check the files of an index. See [Check the files of an index](scripts.md#check-the-files-of-an-index) |
| `static-db-builder/plugin` | `separate`, `callOf`, `logicalOf`, and the types of engine plugins. See [Engine plugins](plugins.md#engine-plugins) |
| `static-db-builder/engine/parquet/internals` | Internal parts of the Parquet engine. They may change in any release. See [Internals and low-level API](internals.md#low-level-table-declarations) |

## Types

The arguments and results of the functions already have types, so you usually do not need to import these.

| Type | Import from | What it describes |
|---|---|---|
| `Config`, `ConfigPlugin`, `PluginConfig`, `ProjectConfig` | `static-db-builder/config` | The config, a [config plugin](plugins.md#config-plugins), what `config()` of a plugin returns, and the config after plugins and defaults |
| `Benchmark`, `Metric`, `Workload`, `WorkloadMetric` | `static-db-builder/config` | The argument of `defineBenchmark()` and `defineWorkload()`, and the names of their metrics |
| `HostPlugin`, `EnginePlugin`, `SearchSetting` | `static-db-builder/config` | A [host](plugins.md#host-plugins), an [engine](plugins.md#engine-plugins), and what a search function in the config returns |
| `Client`, `Manifest`, `ClientOptions` | `static-db-builder/client` | What `createClient()` returns, the [manifest](client.md#manifest), and the [options](client.md#options) of `createClient()` |
| `InferRow` | `static-db-builder` | The row of a declared table, as in `InferRow<typeof articles>` |
| `Table`, `Column`, `LogicalSchema`, `LogicalColumn` | `static-db-builder` | A declared table, one of its columns, and the column types as plain data, such as `{ id: { kind: "integer", nullable: false } }` |
| `Check`, `SearchCheck`, `Published` | `static-db-builder/build` | `check` in the config, its comparison part, and what a `reference` function returns |
| `Source`, `SourcePlugin`, `SourceSnapshot`, `SourceTable` | `static-db-builder/build` | `source` when you declare columns in code, a [source plugin](plugins.md#source-plugins), what `snapshot()` returns, and one of its tables |
| `EngineBuild` | `static-db-builder/build` | An `Engine` together with its `EngineBuilder` |
| `PluginSettings`, `PluginInput`, `PluginOutput` | `static-db-builder/plugin` | The argument of `validate()`, and the argument and result of `compile()` |
| `AlternativesInput`, `Alternative`, `SettingCode` | `static-db-builder/plugin` | The argument of `alternatives()`, one item of its result, and the result of `callOf()` |
| `SeparateIndex`, `SearchIndex`, `Engine`, `EngineBuilder`, `OpenContext`, `WriteContext`, `Written` | `static-db-builder/plugin` | The parts of an engine. See [Engine plugins](plugins.md#fields) |
| `ParquetSetting`, `ContainsSettings`, `InvertedSettings`, `PagefindSetting`, `PagefindSettings`, `JapaneseSettings`, `SstableSetting`, `PmtilesSetting`, `PmtilesOptions`, `SqliteSetting`, `SqliteOptions`, `VectorSetting`, `NearestOptions`, `ZarrSetting`, `GridOptions` | The path of the search function | What the search functions return (`…Setting`), and the options they take |
| `Query`, `Where`, `OrderBy`, `Term`, `TermMatch`, `TermAccess`, `Point` | `static-db-builder/engine/parquet/client` | The argument of [`query()`](../guides/tables.md#search-with-any-condition) and its parts, the results and `access` of [`inverted()`](../guides/similar.md), and the argument of [`covers()`](../guides/places.md) |
| `SqlValue` | `static-db-builder/engine/parquet/sql` | A value you can embed in `db.sql` |
| `PmtilesSource` | `static-db-builder/engine/pmtiles/client` | What a `pmtiles()` search returns. Pass it to `new PMTiles()` |
| `Sql`, `SqlOptions` | `static-db-builder/engine/sqlite/client` | The function that a `sqlite()` search gives you, and its third argument |
| `Hit` | `static-db-builder/engine/vector/client` | One result of a `nearest()` search |
| `Read`, `Window` | `static-db-builder/engine/zarr/client` | The function that a `grid()` search gives you, and its result |

The paths also have a few names that this site does not explain, such as `enginePlugin`. SDB uses them internally, and they may change in any release. For what we promise not to change, see [Compatibility](compatibility.md).
