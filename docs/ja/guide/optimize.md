---
description: アプリが索引をどう使うかを書くと、sdb optimize がほかの設定を測り、数値のよい設定を提案します。
sidebar:
  order: 7
---

# 使い方に合う設定を探す

`sdb optimize` は、アプリが索引をどう使うかの記述を読み、同じ結果を返すほかの設定を測って、数値がもっともよい設定を提案します。`sdb.config.ts`、公開中の索引、`sdb.generated.ts` は書き換えません。

`sdb build` は、データと置き場所を見る規則でファイルを分けます。この規則は、それぞれの検索が呼ばれる頻度、新しいバージョンをアップロードする頻度、置き場所の料金を知りません。`sdb optimize` は、規則では優劣を決められない設定を、これらの値を使って選びます。

[`sdb benchmark`](benchmark.md) は、利用者が書いた候補を比べます。候補どうしで結果が違ってもかまいません。`sdb optimize` は候補を自分で作り、すべての質問で結果が同じ候補だけを採用します。

## 使い方を書く

`workloads/<名前>.workload.ts` に書きます。

```ts
// workloads/app.workload.ts
import { defineWorkload } from "static-db-builder/config"

export default defineWorkload({
  operations: {
    open: {
      share: 4,
      queries: ["c000000001", "c000007001"],
      run: async (db, id) => (await db.companies.byId(id)).map((row) => row.id),
    },
    suggest: {
      share: 1,
      queries: ["a1", "ff0"],
      run: async (db, q) => (await db.companies.suggest(q)).map((row) => row.id),
    },
  },
  usage: { searchesPerMonth: 500_000, updatesPerMonth: 30 },
  prices: { read: 0.36e-6, write: 4.5e-6, storedByte: 0.015e-9 },
  pick: { minimize: "cost", require: { wait: 110 } },
})
```

| 設定 | 内容 |
|---|---|
| `operations` | アプリの操作を、名前ごとに書く。`run` は `db` と質問 1 件を受け取り、結果を特定する値の配列を順番どおりに返す。`queries` は実行する質問の一覧。`share` は、ほかの操作と比べた頻度。既定値は 1 |
| `usage` | `searchesPerMonth` は 1 か月の操作の回数。`updatesPerMonth` は 1 か月に新しいバージョンをアップロードする回数。`versionsKept` は置き場所に残すバージョンの数で、既定値は 1 |
| `network` | `latencyMs` は 1 往復の時間、`bytesPerSecond` は転送の速さ。既定値は、置き場所の `latencyMs` または 50 と、20,000,000 |
| `prices` | 置き場所の料金。1 回の要求（`read`）、1 ファイルの書き込み（`write`）、1 バイトを 1 か月保存（`storedByte`）の金額を書く。通貨は問わない。`free` には、1 か月のうち無料になる量を `reads`、`writes`、`storedBytes` で書く |
| `pick` | 小さくしたい指標（`minimize`）と、守る条件（`require`）。`"current"` は今の設定の値。既定値は `{ minimize: "response" }` |

- 1 つの操作で複数の検索を呼ぶ場合は、すべて `run` に書きます。
- 質問には、できるだけ実際の質問を使ってください。数値はこの質問についてのものなので、利用者が送る質問と違うと、合わない提案になります。
- 料金は、利用する置き場所の料金表を自分で調べて書いてください。SDB は料金表を持っていません。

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
companies_byId-1024         75.5 ms   78.5 ms  302.1 KiB  361.1 KiB            2   3.13  3,067  37.1 MiB
companies_byId-4096         75.0 ms   78.5 ms  292.3 KiB  361.1 KiB            2   3.13  6,139  41.5 MiB
companies_suggest-paged *   67.4 ms   95.1 ms   26.5 KiB  100.3 KiB          2.2    3.4  4,149  38.7 MiB
companies_byId-sstable     100.4 ms  106.2 ms  320.3 KiB  361.1 KiB          2.8   3.93  2,045  37.8 MiB

* companies_suggest-paged has the lowest wait, with the same results for every query.
  open: 74.6 ms -> 60.8 ms, 14.7 KiB, 2 round trips
  suggest: 77.3 ms -> 93.8 ms, 73.7 KiB, 3 round trips

To use it, edit sdb.config.ts:

tables.companies_suggest.layout
- (not set)
+ {"directory":{"latencyMs":0}}
```

この例は、30 万行の表に `exact("id")` と `prefix("name")` を付け、操作 5 回のうち 4 回が ID で行を開く場合です。今の設定では、新しいクライアントは、行を開くだけのときも、前方一致の検索が使うファイルの一覧を読みます。この一覧をページに分けると、行を開く操作は速くなり、前方一致の検索は遅くなります。どちらの影響が大きいかは、操作の頻度で決まります。

`sdb.config.ts` を書き換えたら、`sdb build` を実行してください。ビルドは設定の `check` を実行します。`sdb optimize` は `check` を実行しません。

## 試す候補

結果が変わらないはずの設定を、それぞれのエンジンが出します。SDB は、すべての候補を同じ行からビルドし、すべての質問を実行します。今の設定と結果が 1 件でも違う候補と、失敗した質問がある候補は外します。

| 候補 | 出る条件 | 得るものと失うもの |
|---|---|---|
| `<ファイル>-<数>` | `exact()` のように、キーのハッシュで分けたファイルがある | 分割を半分にすると、ファイルが減り、1 回に読む量が増える。2 倍にすると逆になる。分割の数は、規則が選んだ数の半分から 4 倍までにする |
| `<ファイル>-paged` | `prefix()` の検索が使うファイルの一覧が 1 ファイルにまとまっている | 新しいクライアントが読む量が減る。前方一致の検索は 1 往復増える |
| `<ファイル>-whole` | `prefix()` の検索が使うファイルの一覧がページに分かれている | 前方一致の検索は 1 往復減る。新しいクライアントが読む量が増える |
| `<表>_<検索>-sstable` | 検索が `order` のない `engine/parquet` の `exact()` で、置き場所が範囲を指定して読める | 数千のファイルが 1 つになり、更新のたびに書くファイルが減る。新しいクライアントは 1 往復増える |
| `<表>_<検索>-parquet` | 検索が `engine/sstable` の `exact()` | 上の行の逆 |
| `<表>_<検索>-ahead` | `access.readAhead` を指定していない `inverted()` の検索がある | 短い入力の検索は 1 往復減る。`terms()` を呼んだあと検索をしなければ、読んだ行が無駄になる |
| `combined` | 2 つ以上の検索で、変更がそれぞれ指標を改善した | 検索ごとにもっともよい変更を、まとめてビルドしたもの |

- もっともよい候補を出発点にして、もう一度候補を作ります。これを 3 回まで繰り返します。たとえば、分割を半分にして改善した場合に、4 分の 1 も試します。
- 候補は、`minimize` の指標を 2% 以上改善した場合だけ採用します。それより小さい改善では、設定を 1 つ増やして保守する手間に見合わないためです。
- 候補 1 つごとに、索引を最初からビルドします。大きい表では、候補の数だけビルドする時間がかかります。SDB は、ビルド中の候補の名前と、測り終えた候補の数値を表示します。
- 置き場所の上限に収まらない候補は、ビルドできなかった理由とともに表示します。

## 指標

どの指標も、小さいほうがよい値です。「頻度で重み付け」と書いた指標は、操作ごとに質問の平均を取り、操作の頻度を掛けて合計した値です。

| 指標 | 内容 |
|---|---|
| `response` | `wait` と `compute` の合計。1 回の操作にかかる時間の見積もり。頻度で重み付けする。小さくしたい指標の既定値 |
| `compute` | `sdb optimize` を実行したマシンで、ファイルをそのディスクに置いて検索のコードが動いた時間。頻度で重み付けする。質問ごとに 3 回実行し、もっとも短い回を使う |
| `wait` | 1 回の操作が置き場所を待つ時間の見積もり。頻度で重み付けする。質問 1 件では、往復の数 × `latencyMs` ＋ 読取量 ÷ `bytesPerSecond` |
| `maxWait` | もっとも遅い質問の、待ち時間の見積もり |
| `bytes` | 1 回の操作で読む量。頻度で重み付けする |
| `maxBytes` | もっとも多く読む質問の読取量 |
| `trips` | 前の取得を待つ必要があった往復の数に 1 を足した値。頻度で重み付けする |
| `reads` | 1 回の操作で読むファイルと範囲の数。頻度で重み付けする |
| `files`、`size` | 索引のファイル数と合計の容量 |
| `requests` | 1 か月の読み取りの回数。`searchesPerMonth` × `reads`。`usage.searchesPerMonth` が必要 |
| `writes` | 1 か月に書くファイルの数。バージョンごとにフォルダを分けるので、`updatesPerMonth` × `files`。`usage.updatesPerMonth` が必要 |
| `cost` | `requests`、`writes`、`size` × `versionsKept` のそれぞれから無料の量を引き、料金を掛けて合計した値。`prices` が必要 |

- 読取量、読み取りの回数、往復の数は、`sdb benchmark` と同じ方法で測ります。新しいクライアントの最初の検索について測り、クライアントを作るときに読む `manifest.json` は含めません。Worker のように要求ごとにクライアントを作るアプリに合う測り方です。クライアントを使い続けるアプリでは、2 回目からの検索で読む量が減ります。
- `compute` は実測なので、実行のたびに、またマシンによって少し変わります。この数値で分かるのは、展開する行が増えるなど、検索のコードの仕事が増える設定はどれかです。置き場所での時間は分かりません。2 つの候補の `response` の差が数パーセントのときは、もう一度実行するか、`wait` を小さくする指標にしてください。
- 出力の最初の表には、Wait の前に Response と Compute の列があります。上の例では省いています。
- `wait` は、2 つの数値から計算した見積もりです。展開と絞り込みの時間は含めません（`compute` に入ります）。また、どの読み取りにも同じ遅延を使います。置き場所によっては、あるファイルを初めて読むときが、2 回目以降よりずっと遅くなります。提案された設定は、差を当てにする前に、実際の置き場所で測ってください。
- `cost` は見積もりです。転送の料金、最低料金、アプリ自体の費用は含めません。

## 結果のファイル

`--save` で書く `workloads/<名前>.result.json` には、候補ごとの指標と変更点、選んだ候補、元データのバージョン、使い方と結果のハッシュが入ります。日時と実行時間、`response` と `compute` は入らないので、データと設定が同じなら同じファイルになります。コミットしておくと、データが増えるにつれて提案がどう変わったかを Git で確認できます。
