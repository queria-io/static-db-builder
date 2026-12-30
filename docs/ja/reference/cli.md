---
description: sdb コマンドとオプションのリファレンス。
sidebar:
  order: 4
---

# CLI

`sdb.config.ts` があるディレクトリで `npx sdb <コマンド>` を実行します。

| コマンド | 説明 |
|---|---|
| `sdb init <フォルダ>` | 新しいフォルダにサンプルデータ付きの検索アプリを作成する。プロジェクト外では `npx static-db-builder init <フォルダ>` で実行 |
| `sdb build` | インデックスと `sdb.generated.ts` をビルドする。`check` が設定されている場合は既存インデックスを置き換える前に検証を実行 |
| `sdb check` | ビルド済みのインデックスに対して `check` のみ実行する |
| `sdb benchmark [名前]` | `benchmarks/<名前>.bench.ts` の設定を比較する（省略時は全ファイルを実行） |
| `sdb optimize [名前]` | `workloads/<名前>.workload.ts` のワークロードに対してより高速または低コストな設定を探索する（省略時は全ファイルを実行） |
| `sdb deploy` | インデックスをビルド・アップロード・検証し、新バージョンに切り替える |
| `sdb versions upload` | インデックスをビルド・アップロード・検証する（切り替えは行わない） |
| `sdb versions deploy <id>` | アップロード済みのバージョンに切り替える（ロールバックにも使用） |
| `sdb versions compare <id> [<id>]` | 2 つのバージョンで `check.compare` のクエリを実行し、結果の差分と読み取りデータ量を表示する（ID が 1 つの場合は使用中のバージョンと比較） |
| `sdb versions list` | アップロード済みのバージョンを新しい順に表示する |
| `sdb versions prune --keep <数>` | 新しい順に指定件数と使用中のバージョンを残し、古いバージョンを削除する |
| `sdb --help` | コマンド一覧を表示する（`sdb <コマンド> --help` で個別ヘルプを表示） |
| `sdb --version` | `static-db-builder` のバージョンを表示する |

| オプション | 対象コマンド | 説明 |
|---|---|---|
| `--update` | `build`、`deploy`、`versions upload` | 列の型変更や日本語検索規則の更新を受け入れて `sdb.generated.ts` を再生成する。`deploy` と `versions upload` では公開中アプリと非互換の変更も許可する。[列の型](config.md#列の型)を参照 |
| `--save` | `benchmark`、`optimize` | 結果を `benchmarks/<名前>.result.json` または `workloads/<名前>.result.json` に保存する |
| `--open` | `benchmark` | 比較レポートをブラウザで開く |

- `sdb versions list`、`sdb versions deploy`、`sdb versions prune` は元データなしで実行できます。`sdb versions compare` には設定の検索定義と `check.compare` が必要です。
- [コードで列を宣言する](internals.md#コードで列を宣言する)設定では `sdb build` と `sdb check` のみ利用できます（`--update` は非対応）。
- 詳しい手順は[検索結果のテスト](../guides/check.md)、[ベンチマーク](../guides/benchmark.md)、[設定の最適化](../guides/optimize.md)、[デプロイとロールバック](../guides/deploy.md)を参照してください。
