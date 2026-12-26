---
description: static-db-builder のパッケージから import できるパスと、それぞれの用途。
sidebar:
  order: 8
---

# import できるパス

`static-db-builder` から import できるパスの一覧です。パッケージの中のほかのファイルは、API に含まれません。

## 設定で使うもの

`sdb.config.ts`、`benchmarks/`、`workloads/` で import します。アプリでは import しないでください。ただし、サーバーで [`hostFiles`](client.md#サーバーでクラウドのストレージから読む) に渡すデプロイ先は、アプリでも import します。

| パス | 入っているもの |
|---|---|
| `static-db-builder/config` | `defineConfig`、`defineBenchmark`、`defineWorkload`、`httpPublished`。[設定](config.md)、[検索の設定を比較して選ぶ](../guide/benchmark.md)、[使い方に合う設定を探す](../guide/optimize.md)、[検索結果を確認する](../guide/check.md#指定したインデックスと比較する)を参照 |
| `static-db-builder/source/csv` | `csv`。[元データ](config.md#元データ)を参照 |
| `static-db-builder/source/parquet` | `parquet`。[元データ](config.md#元データ)を参照 |
| `static-db-builder/source/folder` | `folder`。[元データ](config.md#元データ)を参照 |
| `static-db-builder/source/fdl` | `fdl`。[元データ](config.md#元データ)を参照 |
| `static-db-builder/source/views` | `views`。[元データ](config.md#元データ)を参照 |
| `static-db-builder/engine/parquet` | `exact`、`prefix`、`contains`、`inverted`、`covers`、`all`、`query`、`sql`。[検索の関数](search.md)を参照 |
| `static-db-builder/engine/pagefind` | `pagefind`。[記事を検索する](../guide/articles.md)を参照 |
| `static-db-builder/engine/pagefind/japanese` | `japanese`。[日本語の表記の違いに対応する](../guide/articles.md#日本語の表記の違いに対応する)を参照 |
| `static-db-builder/engine/sstable` | キー順に並べた 1 つのファイルから検索する `exact`。[キー順に並べた 1 つのファイルから検索する](search.md#キー順に並べた-1-つのファイルから検索する)を参照 |
| `static-db-builder/engine/pmtiles` | `pmtiles`。[PMTiles のファイルからタイルを読む](search.md#pmtiles-のファイルからタイルを読む)を参照 |
| `static-db-builder/engine/sqlite` | `sqlite`。[SQL でテーブルを検索する](search.md#sql-でテーブルを検索する)を参照 |
| `static-db-builder/engine/vector` | `nearest`。[近いベクトルを検索する](search.md#近いベクトルを検索する)を参照 |
| `static-db-builder/engine/zarr` | `grid`。[配列の範囲を読む](search.md#配列の範囲を読む)を参照 |
| `static-db-builder/host/local` | `local`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/host/workers-assets` | `workersAssets`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/host/s3` | `s3`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/host/gcs` | `gcs`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/host/azure-blob` | `azureBlob`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/host/r2` | `r2`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/host/object-storage` | `objectStorage`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/preset/data-folder` | `dataFolder`。[フォルダに置いたファイルをすべて検索する](../guide/tables.md#フォルダに置いたファイルをすべて検索する)を参照 |

## アプリで使うもの

| パス | 入っているもの |
|---|---|
| `static-db-builder/client` | `createClient`、`hostFiles`、`httpFiles`、`httpRange`、`loadManifest`、`SdbError`。[アプリから読む](client.md)を参照 |

次のパスは、生成されたファイルが import します。`useWasm()` を除いて、自分で import するのは、[コードで列を宣言する](internals.md#コードで列を宣言する)場合だけです。どれも DuckDB を読み込みません。

| パス | 入っているもの |
|---|---|
| `static-db-builder` | `table` と、`text()` や `integer()` などの列の型 |
| `static-db-builder/engine/parquet/client` | 列に対して宣言する、Parquet のエンジンの検索 |
| `static-db-builder/engine/parquet/sql` | `sql()` の検索。`sql()` を使うアプリだけが [Squirreling](https://github.com/hyparam/squirreling) を読み込むように、パスを分けている |
| `static-db-builder/engine/pagefind/client` | Pagefind の検索 |
| `static-db-builder/engine/pmtiles/client` | PMTiles の検索 |
| `static-db-builder/engine/sstable/client` | キー順に並べた 1 つのファイルを読む検索 |
| `static-db-builder/engine/sqlite/client` | SQLite の検索と、アプリで呼ぶ `useWasm()` |
| `static-db-builder/engine/vector/client` | 近いベクトルの検索 |
| `static-db-builder/engine/zarr/client` | 配列の範囲を読む検索 |

## スクリプトとプラグインで使うもの

| パス | 入っているもの |
|---|---|
| `static-db-builder/build` | `buildProject` と、元データを読むプラグインの型。[スクリプトからビルドする](scripts.md#スクリプトからビルドする)と[元データを読むプラグイン](plugins.md#元データを読むプラグイン)を参照 |
| `static-db-builder/check` | 読み取りを数えて比較する関数。[読み取りを数えて比較する](scripts.md#読み取りを数えて比較する)を参照 |
| `static-db-builder/audit` | インデックスのファイルを検査する関数。[インデックスのファイルを検査する](scripts.md#インデックスのファイルを検査する)を参照 |
| `static-db-builder/plugin` | `separate`、`callOf`、`logicalOf` と、エンジンのプラグインの型。[エンジンのプラグイン](plugins.md#エンジンのプラグイン)を参照 |
| `static-db-builder/engine/parquet/internals` | Parquet のエンジンを作っている部品。どのリリースでも変わることがある。[仕組みと低水準の API](internals.md#低水準のテーブルの宣言)を参照 |

## 型

上の関数は引数と返り値に型が付いているので、型を import する必要はほとんどありません。

| 型 | パス | 表すもの |
|---|---|---|
| `Config`、`ConfigPlugin`、`PluginConfig`、`ProjectConfig` | `static-db-builder/config` | 設定、[設定を決めるプラグイン](plugins.md#設定を決めるプラグイン)、プラグインの `config()` が返す設定、プラグインと既定値を当てはめた後の設定 |
| `Benchmark`、`Metric`、`Workload`、`WorkloadMetric` | `static-db-builder/config` | `defineBenchmark()` と `defineWorkload()` の引数と、それぞれの指標の名前 |
| `HostPlugin`、`EnginePlugin`、`SearchSetting` | `static-db-builder/config` | [デプロイ先](plugins.md#デプロイ先のプラグイン)、[エンジン](plugins.md#エンジンのプラグイン)、設定に書く検索の関数の返り値 |
| `Client`、`Manifest`、`Transport` | `static-db-builder/client` | `createClient()` の返り値、[manifest](client.md#manifest)、`createClient()` に[渡すもの](client.md#渡すもの) |
| `InferRow` | `static-db-builder` | 宣言したテーブルの行。`InferRow<typeof articles>` のように書く |
| `Table`、`Column`、`LogicalSchema`、`LogicalColumn` | `static-db-builder` | 宣言したテーブル、テーブルの列、`{ id: { kind: "integer", nullable: false } }` のようにデータで表した列の型 |
| `Check`、`SearchCheck`、`Published` | `static-db-builder/build` | 設定の `check`、そのうち比較の部分、`reference` に書く関数の返り値 |
| `Source`、`SourcePlugin`、`SourceSnapshot`、`SourceTable` | `static-db-builder/build` | 低水準の API の `source`、[元データを読むプラグイン](plugins.md#元データを読むプラグイン)、`snapshot()` の返り値、その中の 1 つのテーブル |
| `EngineBuild` | `static-db-builder/build` | `Engine` と `EngineBuilder` の組 |
| `PluginSettings`、`PluginInput`、`PluginOutput` | `static-db-builder/plugin` | `validate()` の引数、`compile()` の引数と返り値 |
| `AlternativesInput`、`Alternative`、`SettingCode` | `static-db-builder/plugin` | `alternatives()` の引数、その返り値の 1 件、`callOf()` の返り値 |
| `SeparateIndex`、`SearchIndex`、`Engine`、`EngineBuilder`、`OpenContext`、`WriteContext`、`Written` | `static-db-builder/plugin` | エンジンを構成するもの。[エンジンのプラグイン](plugins.md#項目)を参照 |
| `ParquetSetting`、`ContainsSettings`、`InvertedSettings`、`PagefindSetting`、`PagefindSettings`、`JapaneseSettings`、`SstableSetting`、`PmtilesSetting`、`PmtilesOptions`、`SqliteSetting`、`SqliteOptions`、`VectorSetting`、`NearestOptions`、`ZarrSetting`、`GridOptions` | 検索の関数と同じパス | 検索の関数の返り値（`…Setting`）と、関数に渡す設定 |
| `Query`、`Where`、`OrderBy`、`Term`、`TermMatch`、`TermAccess`、`Point` | `static-db-builder/engine/parquet/client` | [`query()`](../guide/tables.md#自由な条件で検索する) の引数とその一部、[`inverted()`](../guide/similar.md) の結果と `access`、[`covers()`](../guide/places.md) の引数 |
| `SqlValue` | `static-db-builder/engine/parquet/sql` | `db.sql` に埋め込める値 |
| `PmtilesSource` | `static-db-builder/engine/pmtiles/client` | `pmtiles()` の検索の返り値。`new PMTiles()` に渡す |
| `Sql`、`SqlOptions` | `static-db-builder/engine/sqlite/client` | `sqlite()` の検索を呼ぶ関数と、その 3 つ目の引数 |
| `Hit` | `static-db-builder/engine/vector/client` | `nearest()` の検索結果の 1 件 |
| `Read`、`Window` | `static-db-builder/engine/zarr/client` | `grid()` の検索を呼ぶ関数と、その返り値 |

これらのパスは、`enginePlugin` のように、このサイトで説明していない名前もいくつか export しています。SDB の内部で使うもので、どのリリースでも変わることがあります。変わらないものは[互換性](compatibility.md)にまとめています。
