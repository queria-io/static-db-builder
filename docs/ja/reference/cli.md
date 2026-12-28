---
description: sdb コマンドとオプションの一覧。
sidebar:
  order: 4
---

# CLI

`sdb.config.ts` があるフォルダで `npx sdb <コマンド>` を実行します。

| コマンド | 動作 |
|---|---|
| `sdb init <フォルダ>` | 新しいフォルダに、サンプルのデータを検索できるページを作る。プロジェクトの外では `npx static-db-builder init <フォルダ>` で実行する |
| `sdb build` | インデックスと `sdb.generated.ts` を作る。設定に `check` があると、新しいインデックスに置き換える前に検査する |
| `sdb check` | 作ってあるインデックスで、`check` の検査だけを実行する |
| `sdb benchmark [名前]` | `benchmarks/<名前>.bench.ts` に書いた設定を比較する。名前を省くと、すべてのファイルを実行する |
| `sdb optimize [名前]` | `workloads/<名前>.workload.ts` に書いた使い方に合う、速い設定や安い設定を探す。名前を省くと、すべてのファイルを実行する |
| `sdb deploy` | インデックスを作り、アップロードして検査し、新しいバージョンに切り替える |
| `sdb versions upload` | インデックスを作り、アップロードして検査する。切り替えはしない |
| `sdb versions deploy <id>` | アップロード済みのバージョンに切り替える。前のバージョンに戻すときも使う |
| `sdb versions compare <id> [<id>]` | `check.compare` のクエリを 2 つのバージョンで実行し、検索結果の違いと読む量を表示する。ID が 1 つのときは、使用中のバージョンと比較する |
| `sdb versions list` | アップロード済みのバージョンを新しい順に表示する |
| `sdb versions prune --keep <数>` | 古いバージョンを消す。新しい順に指定した数のバージョンと、使用中のバージョンは残す |
| `sdb --help` | コマンドの一覧を表示する。`sdb <コマンド> --help` は 1 つのコマンドの使い方を表示する |
| `sdb --version` | static-db-builder のバージョンを表示する |

| オプション | 使えるコマンド | 動作 |
|---|---|---|
| `--update` | `build`、`deploy`、`versions upload` | 列の型や日本語の検索の規則が変わっていても続け、`sdb.generated.ts` を作り直す。`deploy` と `versions upload` では、公開中のアプリが読めなくなる変更でも続ける。[列の型](config.md#列の型)を参照 |
| `--save` | `benchmark`、`optimize` | 結果を `benchmarks/<名前>.result.json` または `workloads/<名前>.result.json` に書く |
| `--open` | `benchmark` | 比較の画面をブラウザで開く |

- `sdb versions list`、`sdb versions deploy`、`sdb versions prune` は、元データがなくても実行できます。`sdb versions compare` には、設定の検索と `check.compare` が必要です。
- [列をコードで宣言する](internals.md#コードで列を宣言する)設定で使えるのは、`sdb build` と `sdb check` だけです。`--update` は使えません。
- 各コマンドの詳しい動作は、[検索結果のテスト](../guides/check.md)、[ベンチマーク](../guides/benchmark.md)、[設定の最適化](../guides/optimize.md)、[デプロイとロールバック](../guides/deploy.md)にあります。
