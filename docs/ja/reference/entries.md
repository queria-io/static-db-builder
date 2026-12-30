---
description: static-db-builder パッケージのエントリーポイントと公開型の一覧。
sidebar:
  order: 9
---

# エントリーポイント

`static-db-builder` から import できる公開パスの一覧です。ここに記載のない内部ファイルはリリースごとに変更される可能性があるため import しないでください。

## 設定で使うもの

`sdb.config.ts`、`benchmarks/`、`workloads/` で import します。クライアントバンドルには含めないでください（例外はサーバー側で [`from`](client.md#サーバーでクラウドストレージから読む) に渡す `r2()` や `s3()` などのホストプラグインです）。

| パス | エクスポート |
|---|---|
| `static-db-builder/config` | `defineConfig`、`defineBenchmark`、`defineWorkload`、`httpPublished`。[設定](config.md)、[ベンチマーク](../guides/benchmark.md)、[設定の最適化](../guides/optimize.md)、[検索結果のテスト](../guides/check.md#指定したインデックスと比較する)を参照 |
| `static-db-builder/source/csv` | `csv`。[元データ](config.md#元データ)を参照 |
| `static-db-builder/source/parquet` | `parquet`。[元データ](config.md#元データ)を参照 |
| `static-db-builder/source/folder` | `folder`。[元データ](config.md#元データ)を参照 |
| `static-db-builder/source/fdl` | `fdl`。[元データ](config.md#元データ)を参照 |
| `static-db-builder/source/views` | `views`。[元データ](config.md#元データ)を参照 |
| `static-db-builder/engine/parquet` | `exact`、`prefix`、`contains`、`inverted`、`covers`、`all`、`query`、`sql`。[検索関数](search.md)を参照 |
| `static-db-builder/engine/pagefind` | `pagefind`。[全文検索](../guides/articles.md)を参照 |
| `static-db-builder/engine/pagefind/japanese` | `japanese`。[日本語の表記の違いに対応する](../guides/articles.md#日本語の表記の違いに対応する)を参照 |
| `static-db-builder/engine/sstable` | 単一ファイル検索の `exact`。[キー順に並べた 1 つのファイルから検索する](search.md#キー順に並べた-1-つのファイルから検索する)を参照 |
| `static-db-builder/engine/pmtiles` | `pmtiles`。[PMTiles のファイルからタイルを読む](search.md#pmtiles-のファイルからタイルを読む)を参照 |
| `static-db-builder/engine/sqlite` | `sqlite`。[SQL でテーブルを検索する](search.md#sql-でテーブルを検索する)を参照 |
| `static-db-builder/engine/vector` | `nearest`。[近いベクトルを検索する](search.md#近いベクトルを検索する)を参照 |
| `static-db-builder/engine/zarr` | `grid`。[配列の範囲を読む](search.md#配列の範囲を読む)を参照 |
| `static-db-builder/host/local` | `local`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/host/workers-assets` | `workersAssets`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/host/s3` | `s3`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/host/gcs` | `gcs`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/host/r2` | `r2`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/host/object-storage` | `objectStorage`。[デプロイ先](hosts.md)を参照 |
| `static-db-builder/preset/data-folder` | `dataFolder`。[フォルダに置いたファイルをすべて検索する](../guides/sources.md#フォルダに置いたファイルをすべて検索する)を参照 |

## アプリで使うもの

| パス | エクスポート |
|---|---|
| `static-db-builder/client` | `createClient`、`loadManifest`、`SdbError`。[クライアント API](client.md)を参照 |

以下のパスは `sdb.generated.ts` が自動で import します。直接 import が必要なのは SQLite の `useWasm()` を呼ぶ場合と[コードで列を宣言する](internals.md#コードで列を宣言する)場合のみです。いずれも DuckDB はバンドルしません。

| パス | エクスポート |
|---|---|
| `static-db-builder` | `table` および列型コンストラクタ（`text()`、`integer()` など） |
| `static-db-builder/engine/parquet/client` | コードで列を宣言する場合に使う Parquet エンジンのクライアント関数 |
| `static-db-builder/engine/parquet/sql` | `sql()` クライアントランタイム（[Squirreling](https://github.com/hyparam/squirreling) をバンドル） |
| `static-db-builder/engine/pagefind/client` | Pagefind クライアントランタイム |
| `static-db-builder/engine/pmtiles/client` | PMTiles クライアントランタイム |
| `static-db-builder/engine/sstable/client` | 単一ファイル `exact` クライアントランタイム |
| `static-db-builder/engine/sqlite/client` | SQLite クライアントランタイムおよび `useWasm()` |
| `static-db-builder/engine/vector/client` | ベクトル近傍検索クライアントランタイム |
| `static-db-builder/engine/zarr/client` | Zarr 配列範囲読み取りクライアントランタイム |

## スクリプトとプラグインで使うもの

| パス | エクスポート |
|---|---|
| `static-db-builder/build` | `buildProject`、`describeSource`、および元データプラグインの型。[スクリプトからビルドする](scripts.md#スクリプトからビルドする)・[元データを読むプラグイン](plugins.md#元データを読むプラグイン)を参照 |
| `static-db-builder/check` | 読み取り計測・比較関数。[読み取りを数えて比較する](scripts.md#読み取りを数えて比較する)を参照 |
| `static-db-builder/audit` | インデックスファイル検査関数。[インデックスのファイルを検査する](scripts.md#インデックスのファイルを検査する)を参照 |
| `static-db-builder/plugin` | `separate`、`callOf`、`logicalOf`、およびエンジンプラグインの型。[エンジンのプラグイン](plugins.md#エンジンのプラグイン)を参照 |
| `static-db-builder/engine/parquet/internals` | Parquet エンジンの内部 API（リリースごとに変更され得る）。[低レベルのテーブル宣言](internals.md#低レベルのテーブル宣言)を参照 |

## 型

関数の引数と戻り値は型推論されるため、通常は明示的に import する必要はありません。

### コア・設定・ビルド・プラグインの型

| 型 | パス | 説明 |
|---|---|---|
| `Config`、`ConfigPlugin`、`PluginConfig`、`ProjectConfig` | `static-db-builder/config` | 設定、[設定を決めるプラグイン](plugins.md#設定を決めるプラグイン)、プラグインの返り値、解決後の設定 |
| `Benchmark`、`Metric`、`Workload`、`WorkloadMetric` | `static-db-builder/config` | `defineBenchmark()` と `defineWorkload()` の引数および指標名 |
| `HostPlugin`、`EnginePlugin`、`SearchSetting` | `static-db-builder/config` | [デプロイ先](plugins.md#デプロイ先のプラグイン)、[エンジン](plugins.md#エンジンのプラグイン)、検索関数の返り値 |
| `Client`、`Manifest`、`ClientOptions`、`SdbErrorCode` | `static-db-builder/client` | `createClient()` の返り値、[manifest](client.md#manifest)、[オプション](client.md#オプション)、エラーコード |
| `InferRow`、`Table`、`Column`、`LogicalSchema`、`LogicalColumn` | `static-db-builder` | 宣言したテーブルの行型（`InferRow<typeof articles>`）、テーブル・列定義、プレーンデータ形式の列スキーマ |
| `Check`、`SearchCheck`、`Published` | `static-db-builder/build` | `check` 設定、比較設定、`reference` 関数の返り値 |
| `Source`、`SourcePlugin`、`SourceSnapshot`、`SourceTable`、`EngineBuild` | `static-db-builder/build` | 低レベル API の `source`、[元データを読むプラグイン](plugins.md#元データを読むプラグイン)、スナップショット型、`Engine` と `EngineBuilder` の組 |
| `PluginSettings`、`PluginInput`、`PluginOutput` | `static-db-builder/plugin` | `validate()` の引数、`compile()` の入出力 |
| `AlternativesInput`、`Alternative`、`SettingCode` | `static-db-builder/plugin` | `alternatives()` の引数・要素、`callOf()` の返り値 |
| `SeparateIndex`、`SearchIndex`、`Engine`、`EngineBuilder`、`OpenContext`、`WriteContext`、`Written` | `static-db-builder/plugin` | エンジンプラグインの構成型。[エンジンのプラグイン](plugins.md#項目)を参照 |

### エンジン設定・クライアントの型

| 型 | パス | 説明 |
|---|---|---|
| `ParquetSetting`、`ContainsSettings`、`InvertedSettings` | `static-db-builder/engine/parquet` | Parquet エンジンの検索設定・オプション型 |
| `Query`、`Where`、`OrderBy`、`Term`、`TermMatch`、`TermAccess`、`Point` | `static-db-builder/engine/parquet/client` | [`query()`](../guides/tables.md#自由な条件で検索する)・[`inverted()`](../guides/similar.md)・[`covers()`](../guides/places.md) のクライアント型 |
| `SqlValue` | `static-db-builder/engine/parquet/sql` | `db.sql` に埋め込める値 |
| `PagefindSetting`、`PagefindSettings` | `static-db-builder/engine/pagefind` | Pagefind の検索設定・オプション型 |
| `JapaneseSettings` | `static-db-builder/engine/pagefind/japanese` | `japanese()` のオプション型 |
| `SstableSetting` | `static-db-builder/engine/sstable` | SSTable `exact()` の設定型 |
| `PmtilesSetting`、`PmtilesOptions` | `static-db-builder/engine/pmtiles` | PMTiles の設定・オプション型 |
| `PmtilesSource` | `static-db-builder/engine/pmtiles/client` | `pmtiles()` の検索返り値（`new PMTiles()` に渡す） |
| `SqliteSetting`、`SqliteOptions` | `static-db-builder/engine/sqlite` | SQLite の設定・オプション型 |
| `Sql`、`SqlOptions` | `static-db-builder/engine/sqlite/client` | `sqlite()` のクエリ関数と第 3 引数 |
| `VectorSetting`、`NearestOptions` | `static-db-builder/engine/vector` | ベクトル `nearest()` の設定・オプション型 |
| `Hit` | `static-db-builder/engine/vector/client` | `nearest()` の検索結果 1 件 |
| `ZarrSetting`、`GridOptions` | `static-db-builder/engine/zarr` | Zarr `grid()` の設定・オプション型 |
| `Read`、`Window` | `static-db-builder/engine/zarr/client` | `grid()` のクエリ関数と戻り値 |

各エントリーポイントには `enginePlugin` のようにドキュメント未記載の内部エクスポートも含まれますが、SDB 内部用でありリリースごとに変更され得ます。互換性ポリシーは[互換性](compatibility.md)を参照してください。
