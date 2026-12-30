---
description: 検索クエリと利用頻度をもとに、応答時間やコストを抑えられる設定を sdb optimize で探索する方法。
sidebar:
  order: 15
---

# 設定の最適化

`sdb optimize` は、実際の検索クエリと利用頻度をもとに、応答時間やストレージ料金を比較してインデックス設定を提案します。比較対象のクエリで検索結果が変わる設定は除外され、設定ファイルが自動で書き換わることはありません。

`sdb build` はデータと配信先の上限だけから既定値を決めますが、特定の検索頻度・更新回数・ストレージ料金に合わせて調整したい場合に `sdb optimize` を使います。独自に用意した設定の比較や、検索結果が変わりうる設定の検証には [`sdb benchmark`](benchmark.md) を使用してください。

## ワークロードの定義

`workloads/<名前>.workload.ts` にアプリの検索パターンを定義します。次の例では、ID による会社ページ表示が 4 回、名前の補完候補表示が 1 回の割合で発生するワークロードを表しています。

```ts
// workloads/app.workload.ts
import { defineWorkload } from "static-db-builder/config"
import type { Database } from "../src/sdb.generated.ts"

export default defineWorkload({
  operations: {
    open: {
      share: 4,
      queries: ["c000000001", "c000007001"],
      run: async (db: Database, id) => (await db.companies.byId(id)).map((row) => row.id),
    },
    suggest: {
      share: 1,
      queries: ["a1", "ff0"],
      run: async (db: Database, q) => (await db.companies.suggest(q)).map((row) => row.id),
    },
  },
  network: { latencyMs: 30 },
  pick: { minimize: "wait", require: { wait: 110 } },
})
```

各 `run` 関数が ID などの配列を返すのは、すべての候補設定で現在の設定とまったく同じ検索結果が返ることを検証するためです。

| 設定 | 内容 |
|---|---|
| `operations` | アプリの操作一覧。`run` に検索処理、`queries` に実際の入力例、`share` に頻度の比率（既定値: `1`）を指定する |
| `pick` | 最小化する指標（`minimize`）と制約条件（`require`）。省略時は `response` を最小化する |
| `usage` | 月間の操作回数（`searchesPerMonth`）、更新回数（`updatesPerMonth`）、保持バージョン数（`versionsKept`、既定値: `1`） |
| `prices` | ストレージ料金（任意の通貨単位）。読み取り 1 回（`read`）、ファイル書き込み 1 回（`write`）、1 バイトあたりの月額保管料金（`storedByte`）。月間無料枠は `free` に `reads`・`writes`・`storedBytes` で指定する |
| `network` | 通信モデル。1 往復の遅延（`latencyMs`、既定値: `50`）と転送速度（`bytesPerSecond`、既定値: `20_000_000`） |

待ち時間ではなく月額ストレージ料金を最小化する場合は、利用サービスの料金表に基づいて `usage` と `prices`（例: 1 リクエスト／1 バイトあたりの米ドル単価）を追加し、`minimize: "cost"` を指定します。

```ts
  usage: { searchesPerMonth: 500_000, updatesPerMonth: 30 },
  prices: { read: 0.36e-6, write: 4.5e-6, storedByte: 0.015e-9 },
  pick: { minimize: "cost", require: { wait: 110 } },
```

- `queries` には利用者が実際に入力するクエリを指定してください。実態と異なるクエリでは適切な提案になりません。
- 1 回のユーザー操作で複数の検索を呼ぶ場合は、同じ `run` 関数内にまとめて記述してください。

## 実行する

```sh
npx sdb optimize          # workloads/ 配下をすべて実行
npx sdb optimize app      # 指定したワークロードのみ実行
npx sdb optimize --save   # 結果を workloads/<名前>.result.json に保存
```

```text
app

                               Wait   Slowest      Bytes   Heaviest  Round trips  Reads  Files      Size
current                     75.1 ms   78.5 ms  295.8 KiB  361.1 KiB            2   3.13  4,091  38.7 MiB
companies.byId-1024         75.5 ms   78.5 ms  302.1 KiB  361.1 KiB            2   3.13  3,067  37.1 MiB
companies.byId-4096         75.0 ms   78.5 ms  292.3 KiB  361.1 KiB            2   3.13  6,139  41.5 MiB
companies.suggest-paged *   67.4 ms   95.1 ms   26.5 KiB  100.3 KiB          2.2    3.4  4,149  38.7 MiB
companies.byId-sstable     100.4 ms  106.2 ms  320.3 KiB  361.1 KiB          2.8   3.93  2,045  37.8 MiB

* companies.suggest-paged has the lowest wait where wait <= 110, with the same results for every query.
  open: 74.6 ms -> 60.8 ms, 14.7 KiB, 2 round trips
  suggest: 77.3 ms -> 93.8 ms, 73.7 KiB, 3 round trips

To use it, edit sdb.config.ts:

indexes.companies.suggest
- prefix("name")
+ prefix("name", { layout: { fileList: "paged" } })
```

※ 実際の CLI 出力では、`Wait` の左側に `Response` 列と `Compute` 列も表示されます。

この 30 万行のテーブル例（`exact("id")` と `prefix("name")`）では、`prefix` のファイル一覧をページ分割することで、新しいクライアントの初期化時にファイル一覧全体をダウンロードしなくて済むようになります。その結果、`suggest` は 1 往復遅くなる一方で `open`（`byId`）が速くなり、`open` の頻度が 4 倍高いため全体の加重平均待ち時間が 75.1 ms から 67.4 ms へ短縮されます。

提案された設定を適用するには、`+` の行に合わせて `sdb.config.ts` を編集し、`npx sdb build` を実行します。`sdb optimize` が表示する待ち時間は見積もりのため、本番へ反映する前に、実際の環境でも速くなるか確認してください。

候補ごとにインデックスを再ビルドするため、テーブルが大きいほど実行時間が長くなります。

## 比較対象の設定

検索結果が 1 件でも変わる候補やエラーになる候補は除外され、対象指標が 2% 以上改善する設定のみ提案されます。配信先の上限を超える候補は、ビルドできなかった理由とともに表示されます。

| 候補名 | 変更内容 | メリット | デメリット |
|---|---|---|---|
| `<ファイル>-<数>` | `exact()` などのパーティション数を増減 | ファイル数または 1 回あたりの読み取りデータ量を削減 | 読み取りデータ量またはファイル数が増加 |
| `<ファイル>-paged` / `-whole` | `prefix()` の `fileList` を `"paged"` と `"whole"` で切り替え | `"paged"` は初回起動の読み取り量を削減、`"whole"` は `prefix()` の通信を 1 往復削減 | 初回読み取り量と `prefix()` の往復数のトレードオフ |
| `<テーブル>.<検索>-sstable` / `-parquet` | `order` 未指定の `exact()` を `engine/parquet` と `engine/sstable` で切り替え（Range 読み取り対応の配信先のみ） | `sstable` は更新時の書き込みファイル数を削減、`parquet` は初回クライアントの通信を 1 往復削減 | 書き込みファイル数と初回遅延のトレードオフ |
| `<テーブル>.<検索>-ahead` | `inverted()` に `access.readAhead` を有効化 | 短い入力の検索で通信を 1 往復削減 | `terms()` のみ呼ぶと不要な行を読み取る |
| `<テーブル>.<検索>-postingRows-<件数>` | `select` と `document` を使わない `contains()` で候補の分割単位を変更 | 先頭ページの読み取り量を削減 | 値を小さくするとファイル数が増える |
| `combined` | 各検索の最適な変更を組み合わせる | 独立した改善効果を合算できる | — |

ページごとの検索を比較するには、ワークロードで `search.page()` を呼び出し、結果の行 ID を返します。ビルド時に自動で決めた件数、または `postingRows` に指定した件数の半分と 2 倍を試します。`postingRows` を省略した場合は、最初に 128 件と 512 件を試します。次の比較では、前回選ばれた件数を基準にします。提案を採用するには、設定を変更して再ビルドします。

## 指標

すべての指標は値が小さいほど優れています。

| 指標 | 内容 |
|---|---|
| `response` | 1 操作あたりの推定合計時間（`wait` ＋ `compute`） |
| `wait` | 推定ネットワーク待ち時間（ラウンドトリップ数 × `latencyMs` ＋ 読み取りデータ量 ÷ `bytesPerSecond`） |
| `compute` | `sdb optimize` 実行マシンで計測した検索処理の実行時間 |
| `maxWait` | 最も遅いクエリの `wait` |
| `bytes` | 1 操作あたりの加重平均読み取りデータ量 |
| `maxBytes` | 単一クエリでの最大読み取りデータ量 |
| `reads` | 1 操作あたりの加重平均読み取り回数 |
| `trips` | 1 操作あたりの加重平均ラウンドトリップ数 |
| `files`、`size` | インデックスのファイル数と合計サイズ |
| `requests` | 月間の推定読み取り回数（`usage.searchesPerMonth` が必要） |
| `writes` | 月間の推定書き込みファイル数。更新ごとに全ファイルを書き込む前提（`usage.updatesPerMonth` が必要） |
| `cost` | 月間の推定ストレージ料金。`requests`・`writes`・保管サイズから `free` の月間無料枠を差し引いて算出（`prices` が必要） |

`response`・`wait`・`compute`・`bytes`・`reads`・`trips` は、`operations` の各操作の平均値を `share` で加重平均した値です。

数値を読む際は次の点に注意してください。

- 新しいクライアントでの初回検索を前提としており、`manifest.json` の読み取りは含みません。クライアントを使い回すアプリでは 2 回目以降の読み取りデータ量が減ります。
- `wait` はどのファイルも同じ遅延で読める前提です。サービスによっては初回アクセス時の遅延が大きくなることがあります。
- `compute` は実行ごとに多少変動します。`response` の差が数パーセント程度なら再実行するか、`minimize: "wait"` で比較してください。
- `cost` にはデータ転送料、最低利用料金、アプリ側の実行コストは含まれません。

## 結果ファイル

`--save` を付けて実行すると、各候補の指標と提案結果を `workloads/<名前>.result.json` に保存します。Git にコミットしておくと、データの増加に伴う提案の変化を追跡できます。
