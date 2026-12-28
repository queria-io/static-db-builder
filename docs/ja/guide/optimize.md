---
description: 検索の頻度や更新の回数を書いておくと、sdb optimize が、速い設定や安い設定を探して提案する。
sidebar:
  order: 11
---

# 使い方に合う設定を探す

`sdb optimize` は、検索結果を変えずに、もっと速い設定や、料金の安い設定がないかを探します。いくつかの設定で実際にインデックスを作って測り、いちばんよいものを提案します。設定ファイルは自動では変わりません。

普通のサイトでは、`sdb build` が選ぶ設定で十分です。検索の回数や更新の回数が多く、待ち時間や料金を減らしたいときに使ってください。`sdb build` は、データと置く場所だけを見て、ファイルの分け方を決めます。`sdb optimize` は、検索の頻度、更新の回数、料金も使います。

自分で書いた設定を比較するときや、検索結果が変わる設定を試すときは、[`sdb benchmark`](benchmark.md) を使います。

## 使い方を書く

`workloads/<名前>.workload.ts` に、アプリがどう検索するかを書きます。次の例は、ID で会社のページを開く操作が 4 回、入力の候補を出す操作が 1 回の割合で起きるアプリです。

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
  usage: { searchesPerMonth: 500_000, updatesPerMonth: 30 },
  prices: { read: 0.36e-6, write: 4.5e-6, storedByte: 0.015e-9 },
  pick: { minimize: "cost", require: { wait: 110 } },
})
```

| 設定 | 内容 |
|---|---|
| `operations` | アプリの操作。`run` に検索を、`queries` に実際のクエリを、`share` に頻度の割合を書く。`run` は、ID などの配列を返す。`share` を省略すると 1 |
| `usage` | 1 か月の操作の回数（`searchesPerMonth`）と、更新の回数（`updatesPerMonth`）。`versionsKept` は、残しておくバージョンの数。省略すると 1 |
| `prices` | 置く場所の料金。読み取り 1 回（`read`）、ファイルの書き込み 1 回（`write`）、1 バイトを 1 か月置く料金（`storedByte`）。通貨は何でもよい。`free` には、1 か月の無料の量を `reads`、`writes`、`storedBytes` で書く |
| `pick` | 小さくしたい指標（`minimize`）と、守る条件（`require`）。省略すると、時間（`response`）を小さくする |
| `network` | 通信の速さ。1 往復の時間（`latencyMs`）と、1 秒に送れる量（`bytesPerSecond`）。省略すると 50 と 20,000,000 |

- `queries` には、利用者が実際に入力しているクエリを書いてください。違うクエリで測ると、合わない設定が提案されます。
- 1 つの操作で複数の検索を呼ぶときは、すべて `run` に書きます。
- 料金は、使うサービスの料金表で確認してください。SDB には入っていません。

## 実行する

```sh
npx sdb optimize          # workloads/ のすべて
npx sdb optimize app      # 1 つだけ
npx sdb optimize --save   # 結果を workloads/<名前>.result.json に書く
```

```text
app

                               Wait   Slowest      Bytes   Heaviest  Round trips  Reads  Files      Size
current                     75.1 ms   78.5 ms  295.8 KiB  361.1 KiB            2   3.13  4,091  38.7 MiB
companies.byId-1024         75.5 ms   78.5 ms  302.1 KiB  361.1 KiB            2   3.13  3,067  37.1 MiB
companies.byId-4096         75.0 ms   78.5 ms  292.3 KiB  361.1 KiB            2   3.13  6,139  41.5 MiB
companies.suggest-paged *   67.4 ms   95.1 ms   26.5 KiB  100.3 KiB          2.2    3.4  4,149  38.7 MiB
companies.byId-sstable     100.4 ms  106.2 ms  320.3 KiB  361.1 KiB          2.8   3.93  2,045  37.8 MiB

* companies.suggest-paged has the lowest wait, with the same results for every query.
  open: 74.6 ms -> 60.8 ms, 14.7 KiB, 2 round trips
  suggest: 77.3 ms -> 93.8 ms, 73.7 KiB, 3 round trips

To use it, edit sdb.config.ts:

indexes.companies.suggest
- prefix("name")
+ prefix("name", { layout: { fileList: "paged" } })
```

これは、30 万行のテーブルに `exact("id")` と `prefix("name")` を付けた例です。`*` の付いた行が、提案された設定です。

この設定では、ID でページを開く操作が速くなり、入力の候補を出す操作が遅くなります。ID で開くほうが 4 倍多いので、全体の待ち時間は 75.1 ms から 67.4 ms に減ります。

提案された設定を使うときは、`+` の行に書き換えて `npx sdb build` を実行します。書き換える前に、実際の環境でも速くなるかを確認してください。`sdb optimize` が表示する待ち時間は見積もりです。

テーブルが大きいと時間がかかります。試す設定ごとに、インデックスを最初から作るためです。

## 試す設定

検索結果が今と 1 件でも違う設定と、エラーになる設定は、候補から外します。

| 名前 | 変えること | よくなること | 悪くなること |
|---|---|---|---|
| `<ファイル>-<数>` | `exact()` などのファイルを分ける数を減らす | ファイルの数が減る | 1 回に読む量が増える |
| `<ファイル>-<数>` | 同じく、分ける数を増やす | 1 回に読む量が減る | ファイルの数が増える |
| `<ファイル>-paged` | `prefix()` が使うファイルの一覧を分ける | 新しいクライアントが読む量が減る | `prefix()` の通信が 1 往復増える |
| `<ファイル>-whole` | 分かれている一覧を 1 つにまとめる | `prefix()` の通信が 1 往復減る | 新しいクライアントが読む量が増える |
| `<テーブル>_<検索>-sstable` | `engine/parquet` の `exact()` を `engine/sstable` にする | 更新で書くファイルが減る | 新しいクライアントの通信が 1 往復増える |
| `<テーブル>_<検索>-parquet` | `engine/sstable` の `exact()` を `engine/parquet` にする | 新しいクライアントの通信が 1 往復減る | 更新で書くファイルが増える |
| `<テーブル>_<検索>-ahead` | `inverted()` に `access.readAhead` を付ける | 短い入力の検索の通信が 1 往復減る | `terms()` だけを呼ぶと、読んだ行が無駄になる |
| `combined` | 検索ごとにいちばんよかった変更をまとめる | | |

- いちばんよかった設定から、さらに変えた設定も試します。これを 3 回まで繰り返します。
- 指標が 2% 以上よくなる設定だけを提案します。
- ファイルを分ける数は、`sdb build` が選んだ数の半分から 4 倍までを試します。
- `-sstable` を試すのは、`order` を指定していない検索で、ファイルの一部だけを読めるところに置いている場合です。
- 置く場所の上限を超える設定は、作れなかった理由と一緒に表示します。

## 指標

どの指標も、小さいほうがよい値です。

| 指標 | 内容 |
|---|---|
| `response` | 1 回の操作にかかる時間の見積もり。`wait` と `compute` の合計 |
| `wait` | 通信を待つ時間の見積もり。往復の回数 × `latencyMs` ＋ 読む量 ÷ `bytesPerSecond` |
| `compute` | 検索のコードが動いた時間。`sdb optimize` を実行したマシンで 3 回測り、いちばん短いものを使う |
| `maxWait` | いちばん遅いクエリの `wait` |
| `bytes` | 1 回の操作で読む量 |
| `maxBytes` | いちばん多く読むクエリの量 |
| `reads` | 1 回の操作で読む回数 |
| `trips` | 1 回の操作での、通信の往復の回数 |
| `files`、`size` | インデックスのファイルの数と、合計のサイズ |
| `requests` | 1 か月の読み取りの回数。`usage.searchesPerMonth` が必要 |
| `writes` | 1 か月に書くファイルの数。更新のたびに、すべてのファイルを書く。`usage.updatesPerMonth` が必要 |
| `cost` | 1 か月の料金の見積もり。`requests`、`writes`、保存するサイズから無料の量を引き、料金を掛けて合計する。`prices` が必要 |

`response`、`wait`、`compute`、`bytes`、`reads`、`trips` は、操作ごとの平均に `share` の割合を掛けて合計した値です。

数値を見るときは、次の点に注意してください。

- 新しいクライアントで最初に検索したときの値です。`manifest.json` を読む量は含めません。クライアントを使い続けるアプリでは、2 回目の検索から読む量が減ります。
- `wait` は、どのファイルの読み取りにも同じ時間がかかるとして計算します。実際には、ファイルを初めて読むときに時間がかかるサービスもあります。
- `compute` は、実行するたびに少し変わります。`response` の差が数パーセントのときは、もう一度実行するか、`minimize: "wait"` で比較してください。
- `cost` には、データの転送、最低料金、アプリの料金は含めません。
- 実際の出力では、Wait の左に Response と Compute の列もあります。

## 結果のファイル

`--save` を付けると、設定ごとの指標と選ばれた設定を、`workloads/<名前>.result.json` に書きます。コミットしておくと、データが増えたときに提案がどう変わったかを Git で確認できます。日時、`response`、`compute` は入らないので、同じデータと設定なら同じ内容になります。
