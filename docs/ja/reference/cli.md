---
description: sdb コマンドとオプションの一覧。
sidebar:
  order: 4
---

# CLI

`sdb.config.ts` があるフォルダで `npx sdb <コマンド>` を実行します。

| コマンド | 動作 |
|---|---|
| `sdb build` | インデックスと `sdb.generated.ts` を作る。`check` を書いた場合は、切り替える前に検査する |
| `sdb check` | いまローカルにあるインデックスで `check` の検索をもう一度実行する |
| `sdb benchmark [名前]` | `benchmarks/<名前>.bench.ts` の候補を比較する。名前を省くとすべて実行する |
| `sdb optimize [名前]` | `workloads/<名前>.workload.ts` の使い方について、同じ結果を返す設定を測り、もっともよい設定を提案する。名前を省くとすべて実行する |
| `sdb deploy` | ビルド、アップロード、検査、新しいバージョンへの切り替えを続けて行う |
| `sdb versions upload` | ビルド、アップロード、検査を行う。使用中のバージョンは変わらない |
| `sdb versions deploy <id>` | アップロード済みのバージョンに切り替える。前のバージョンに戻すときも使う |
| `sdb versions compare <id> [<id>]` | `check.compare` のクエリを、使用中のバージョンとほかのバージョン、または 2 つのバージョンで実行し、変わった答えと読取量を表示する |
| `sdb versions list` | アップロード済みのバージョンを新しい順に表示する |
| `sdb versions prune --keep <数>` | 新しい順に指定した数のバージョンと、使用中のバージョンを残して、ほかを消す |
| `sdb --help` | コマンドの一覧を表示する。`sdb <コマンド> --help` は 1 つのコマンドの使い方を表示する |
| `sdb --version` | static-db-builder のバージョンを表示する |

| オプション | 使えるコマンド | 動作 |
|---|---|---|
| `--update` | `build`、`deploy`、`versions upload` | 列の型や検索の規則の変更を受け入れて、生成コードを作り直す。`deploy` と `versions upload` では、今のアプリが読めないインデックスになる変更も受け入れる。[列の型](config.md#列の型)を参照 |
| `--save` | `benchmark`、`optimize` | 結果を `benchmarks/<名前>.result.json` または `workloads/<名前>.result.json` に書く |
| `--open` | `benchmark` | 比較の画面をブラウザで開く |

- `sdb versions list`、`sdb versions deploy`、`sdb versions prune` は元データを読まないので、元データがなくても前のバージョンに戻せます。`sdb versions compare` も元データの行は読みませんが、設定に検索と `check.compare` が必要です。
- [列をコードで宣言する](internals.md#コードで列を宣言する)設定で使えるのは、`sdb build` と `sdb check` だけです。`--update` は使えません。
- 各コマンドの詳しい動作は、[検索結果を確認する](../guide/check.md)、[検索の設定を比較して選ぶ](../guide/benchmark.md)、[使い方に合う設定を探す](../guide/optimize.md)、[デプロイして切り替える](../guide/deploy.md)にあります。
