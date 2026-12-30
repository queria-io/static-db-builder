---
description: indexes に書く検索の関数と、その設定。
sidebar:
  order: 2
---

# 検索関数

設定の `indexes` に、テーブルごとに書く関数の一覧です。パスを書いていないものは、`static-db-builder/engine/parquet` から import します。どれを使うか迷ったときは、[エンジンの比較](../guides/engines.md)を参照してください。

| 書き方 | 返すもの |
|---|---|
| `exact("id")` | 列の値が一致する行 |
| `prefix("title")` | 列の値が入力で始まる行 |
| `contains("title")` | 列の値に入力が含まれる行。入力は 2 文字以上 |
| `inverted("title")` | 入力と似た文字列を持つ行と、一致した言葉。[あいまい検索](../guides/similar.md)を参照 |
| `covers("geometry")` | 指定した緯度と経度を含む区域。[地理空間検索](../guides/places.md)を参照 |
| `all()` | すべての行 |
| `query()` | 呼び出すときに渡した条件に合う行。[自由な条件で検索する](../guides/tables.md#自由な条件で検索する)を参照 |
| `static-db-builder/engine/sstable` の `exact("id")` | 列の値が一致する行。大きいテーブルを頻繁に更新するときに使う。試験中。[キー順に並べた 1 つのファイルから検索する](#キー順に並べた-1-つのファイルから検索する)を参照 |
| `static-db-builder/engine/pmtiles` の `pmtiles("name", { … })` | 地図などのタイル。[PMTiles のファイルからタイルを読む](#pmtiles-のファイルからタイルを読む)を参照 |
| `static-db-builder/engine/vector` の `nearest("embedding")` | ベクトルが入力に近い行を、近い順に。試験中。[近いベクトルを検索する](#近いベクトルを検索する)を参照 |
| `static-db-builder/engine/sqlite` の `sqlite({ … })` | SQL の結果。大きいテーブル向け。試験中。[SQL でテーブルを検索する](#sql-でテーブルを検索する)を参照 |
| `static-db-builder/engine/zarr` の `grid("height", { axes: ["y", "x"] })` | 格子状に並んだ値のうち、指定した範囲。試験中。[配列の範囲を読む](#配列の範囲を読む)を参照 |
| `static-db-builder/engine/pagefind` の `pagefind({ … })` | 言葉が一致する記事を、関連の強い順に。[全文検索](../guides/articles.md)を参照 |

## 共通の設定

`static-db-builder/engine/parquet` の関数の、2 つ目の引数に書く設定です。`all()` と `query()` では 1 つ目の引数に書きます。

| 設定 | 使える関数 | 内容 |
|---|---|---|
| [`order`](#結果の順番と件数) | `exact`、`prefix`、`contains`、`inverted`、`all`、`query` | 結果の行の順番 |
| [`filterBy`](#絞り込み) | `contains`、`inverted` | 検索と同時に絞り込む列 |
| [`normalize`](#大文字と小文字全角と半角) | `prefix`、`contains`、`inverted` | 同じ文字とみなす範囲 |
| [`tokenize`](#文字列の分け方) | `contains`、`inverted` | 文字列を何文字ずつに分けるか |
| [`document`](#文字列の分け方) | `contains`、`inverted` | 1 つの文書が複数の行に分かれているときの、文書を表す列 |
| [`select`、`position`](#一部の列だけを返す) | `contains` | 結果に含める列と、見つかった位置 |
| [`layout`](#ファイルの分け方) | すべて | ファイルの分け方と圧縮 |

### 結果の順番と件数

`order` には、列の名前か DuckDB の式を、優先する順に書きます。例: `order: ["price", "id"]`。

`contains` と `prefix` は、呼び出すときに `limit` を渡すと、返す行の数を減らせます。渡さないと、見つかった行をすべて返します。読むファイルはどちらも同じです。

```ts
await db.items.search("スピーカー", { limit: 20 })
```

- `prefix` は、検索する列の順に返します。`order` は、その列の値が同じ行の順番だけを決めます。
- `contains` は `order` の順に返します。ただし、`filterBy` を設定していて、見つかる行が多い言葉では、`filterBy` の値ごとにまとまって返ることがあります。
- 自分で決めた順番で上位の行を選ぶときは、`limit` を渡さずに、すべての行を並べ替えてから選んでください。

### 絞り込み

`filterBy` に文字列の列を 1 つ書くと、検索するときに `where` で絞り込めます。複数の値を渡すと、どれかに一致する行を返します。

```ts
await db.items.search("スピーカー", { where: { category: ["音響", "小物"] } })
```

多くの行で見つかる言葉では、絞り込むと読む量も減ります。

### 大文字と小文字、全角と半角

`contains`、`inverted`、`prefix` は、大文字と小文字、全角と半角を区別しません。`ｽﾋﾟｰｶｰ` で「スピーカー」が、`SPEAKER` で「Speaker」が見つかります。返す行の文字は、元のままです。

区別するときは `normalize: []` と書きます。既定の値は `["nfkc", "lowercase"]` です。

| 値 | 内容 |
|---|---|
| `"nfkc"` | 全角と半角などを同じ文字とみなす（Unicode の NFKC 正規化）。`①` と `1`、`㈱` と `(株)` も同じ文字になる |
| `"lowercase"` | 大文字と小文字を同じ文字とみなす |

- `exact` は、いつも区別します。
- `inverted` の `terms()` が返す言葉は、小文字や半角に変換されています。ほかの文字列と比較するときは、同じように変換してください。
- `prefix` は、変換した文字の順に行を並べます。

### 文字列の分け方

`contains` と `inverted` は、列の文字列を短い言葉に分けて索引を作ります。`tokenize` で分け方を選びます。

| 値 | 分け方 | 向いている場合 |
|---|---|---|
| `"bigram"`（既定） | 1 文字ずつずらしながら 2 文字ずつ | 2 文字の言葉でも検索する |
| `"trigram"` | 1 文字ずつずらしながら 3 文字ずつ | 行が多く、2 文字では見つかる行が多すぎる。`contains` の入力は 3 文字以上になる |

1 つの文書を複数の行に分けて入れているときは、`document` に文書を表す列を書きます。

`contains` は、行を読む前に、入力に含まれる言葉を辞書のファイルから探します。完全一致で見つからないときだけ `contains` を使う場合は、完全一致の検索と同時に、同じ入力で `db.items.search.preload(text)` を呼んでください。先に辞書を読むので、待ち時間を減らせます。

### 一部の列だけを返す

`contains` に `select` を書くと、その列だけを返します。例: `contains("body", { select: ["id"] })`。インデックスのサイズも小さくなります。必要なのが ID だけのときや、本文を別の場所から取得するときに使います。

`position` も書くと、最初に見つかった位置を、指定した名前で結果に加えます。値は、その位置より前にある文字の数です。`contains("title", { select: ["id"], position: "at" })` で、題名の先頭に見つかった行は `{ id: "001", at: 0 }` になります。

- 検索する列そのものは、`select` に書けません。
- `filterBy`、`document`、`layout.dictionary` と一緒には使えません。`preload` も使えません。
- `position` の値は、`normalize` で変換した文字で数えます。元の文字列を切り出す位置には使えません。

### ファイルの分け方

`layout` は、インデックスのファイルの分け方と圧縮を決めます。検索結果は変わりません。普通は書かなくてかまいません。SDB が、置く場所の上限とデータの量から決めます。[`sdb optimize`](../guides/optimize.md) が提案したときに書いてください。

| 項目 | 使える関数 | 内容 |
|---|---|---|
| `buckets` | `all` と `query` 以外 | ファイルを分ける数。増やすと、1 回に読む量が減り、ファイルが増える |
| `zstdLevel` | すべて | 圧縮のレベル。1〜22 |
| `fileList` | `prefix` | ファイルの一覧の置き方。`"whole"` は 1 つにまとめ、`"paged"` は分ける |

`contains` と `inverted` には、言葉の一覧のファイル（`dictionary`）と、行のファイル（`postings`）があります。別々に書いてください。

```ts
inverted("title", { layout: { dictionary: { buckets: 4 }, postings: { zstdLevel: 9 } } })
```

`filterBy` を使うと、多くの行で見つかる言葉のファイルは `filterBy` の値ごとに分かれます。`buckets` は、ほかの言葉の行だけに使われます。

## query() の条件

基本の条件は、[自由な条件で検索する](../guides/tables.md#自由な条件で検索する)にあります。ここには、ほかの条件と細かい動作を書きます。

| 条件 | 書き方 |
|---|---|
| 文字列を、大文字と小文字、全角と半角を区別して比較する | `{ contains: "Speaker", normalize: [] }` |
| 条件に合うか、空欄 | `{ gte: 100, orNull: true }` |
| リストに値が含まれる | `{ has: "音響" }` |
| リストに、どれかの値が含まれる | `{ hasSome: ["音響", "映像"] }` |
| リストに、すべての値が含まれる | `{ hasEvery: ["音響", "映像"] }` |

- 空欄の行は、`null` と `orNull: true` 以外の条件には合いません。`{ not: "音響" }` も、空欄の行は返しません。
- `orNull: true` は、空欄が「制限なし」や「不明」を表す列に使います。たとえば `{ max_age: { gte: 30, orNull: true } }` は、上限の年齢がない行も返します。
- 複数の列で並べ替えるときは、`orderBy: [{ category: "asc" }, { price: "desc" }]` と書きます。空欄の行は、昇順でも降順でも最後になります。`orderBy` がなければ、設定の `order` の順に返します。
- `limit` がなければ、条件に合う行をすべて返します。
- 値のリストを持つ列に使える条件は、`has`、`hasSome`、`hasEvery`、`null`、`{ not: null }` です。並べ替えには使えません。
- 値が `undefined` の条件はエラーになります。条件を付けないときは、その列を `where` に書かないでください。

## sql() の動作

基本の使い方は、[SQL で集計や結合をする](../guides/tables.md#sql-で集計や結合をする)にあります。

- 使える構文は、[Squirreling の README](https://github.com/hyparam/squirreling) にあります。
- `${max}` のように書いた値は、SQL の一部ではなく値として扱います。利用者が入力した値も、そのまま渡せます。
- 結果に型を付けるときは、`db.sql<型>` と書きます。
- 件数と整数の合計は `number` で返します。2 の 53 乗を超える合計には誤差が出ます。
- 並べ替えると、空欄の行は最後になります。
- 絵文字などの U+FFFF を超える文字と、全角英数字などの U+E000 から U+FFFF の文字が混ざる列では、並び順が `query()` や DuckDB と違います。

## 複数の値をまとめて検索する

`exact()` で複数の値を検索するときは、`many()` を使います。1 つずつ検索するより、読む回数が減ります。

```ts
const rows = await db.items.byId.many(["a1", "a2", "b7"])
```

- 渡した値の順番では返りません。どの値の行かは、列の値で判定してください。
- 見つからない値は、結果に入りません。同じ値を 2 回渡しても、行は 1 回だけ返ります。
- `parquet` と `sstable` のどちらの `exact()` でも使えます。`sstable` では、同じ地域のメッシュコードのように近い値をまとめると、読む回数が特に減ります。

## キー順に並べた 1 つのファイルから検索する

`static-db-builder/engine/sstable` の `exact()` は、すべての行を 1 つのファイルに入れ、検索のときに必要な部分だけを読みます。返す行は、`engine/parquet` の `exact()` と同じです。行が増えてもファイルの数が増えないので、大きいテーブルを頻繁に更新するときに、書き込みの料金を減らせます。

このエンジンは試験中です。[ファイルの一部を読める場所](hosts.md#上限)で使えます。

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/sstable"

indexes: { items: { byId: exact("id") } },
```

```ts
const rows = await db.items.byId("a1")
```

- 検索する列は、空欄のない文字列か整数の列にします。
- 同じ値の行が複数あるとき、返す順番は決まっていません。
- 検索 1 つにつき、データのファイル `data.sst` と、行の場所を書いたファイル `index.zst` ができます。
- 最初の検索で `index.zst` をすべて読みます。その後は、1 回の検索で `data.sst` の一部を 1 回読みます。`db` を使い続けるか、`createClient` に [`memory`](client.md#リクエストの間でバージョンを再利用する) を渡すと、`index.zst` を何度も読まずに済みます。
- `exact("id", { zstdLevel: 9 })` のように、データの圧縮レベル（Zstandard）を 1 から 19 の整数で指定できます。大きくすると、`data.sst` が小さくなり、ビルドに時間がかかります。検索の書き方と結果は変わりません。指定しないときは 3 です。
- 1 行が大きいテーブルでは、[`limits.maxReadBytes`](config.md) を、いちばん大きい行のサイズ以上にしてください。
- `createClient` に `files` を渡すときは、`range` も渡します。
- ファイルの形式は、リリースのたびに変わることがあります。変わったときは、インデックスを作り直します。

SSTable の展開には既定で `fzstd` を使います。`node:zlib` の `zstdDecompressSync` が使える環境では、Node.js の起動時に `--conditions=sdb-native-zstd` を付けるか、バンドラーの解決条件に `sdb-native-zstd` を加えると、ネイティブの展開処理を使えます。索引の再作成は不要です。ブラウザーでは既定の設定を使ってください。

## 近いベクトルを検索する

`static-db-builder/engine/vector` の `nearest()` は、渡した数値の並び（ベクトル）に近い行を、近い順に返します。意味の近い文章や、特徴の似た場所を探すときに使います。

列には、数値のリストを入れます。長さは、すべての行で同じにします。文章の意味で検索するときは、文章から作った埋め込みベクトルを入れます。

このエンジンは試験中です。[ファイルの一部を読める場所](hosts.md#上限)で使えます。

```ts
// sdb.config.ts
import { nearest } from "static-db-builder/engine/vector"

indexes: {
  areas: { similar: nearest("features", { metric: "euclidean" }) },
},
```

```ts
const hits = await db.areas.similar(features, { limit: 5 })
// [{ row: { name: "…", features: [ … ] }, distance: 0.41 }, … ]
```

`features` には、列と同じ長さの数値の配列を渡します。文章や画像から検索するときは、列を作ったのと同じモデルを使って、アプリでベクトルを作ります。

テーブルにある行と似た行を探すときは、先にその行を取得し、そのベクトルを渡します。

```ts
// indexes.areas に、similar と並べて byCode: exact("code") を書いた場合
const [area] = await db.areas.byCode("13101")
const hits = await db.areas.similar(area.features, { limit: 6 })
// 最初の結果は、距離 0 のその行自身
```

| 設定 | 説明 | 既定値 |
|---|---|---|
| `metric` | 近さの測り方。`"cosine"` はベクトルの向きだけを比較する。`"euclidean"` は直線距離を比較する | `"cosine"` |

- 最初の検索で、すべてのベクトルを読みます。長さ 16 のベクトル 22 万件で、読む量は 13 MiB、1 回の検索は約 20 ミリ秒でした。件数が多いときや、ベクトルが長いときは、先に読む量と時間を確認してください。
- その後の検索では、返す行だけを読みます。
- すべてのベクトルと比較するので、近い行を見落とすことはありません。
- 返す行の数は `limit` で決めます。既定は 10 です。
- ベクトルは 32 ビットの浮動小数点数で保存します。返す行のベクトルも、その精度になります。
- ベクトルのない行、長さの違うベクトル、NULL・NaN・無限大が入ったベクトルがあると、ビルドが止まります。`"cosine"` では、すべて 0 のベクトルでも止まります。
- ファイルの形式は、リリースのたびに変わることがあります。変わったときは、インデックスを作り直します。

## SQL でテーブルを検索する

`static-db-builder/engine/sqlite` の `sqlite()` を使うと、大きいテーブルを SQL で検索できます。テーブルを [SQLite](https://www.sqlite.org/) のファイルにし、検索のときに必要な部分だけを読みます。利用者が条件を自由に組み合わせる検索に向いています。

このエンジンは試験中です。[ファイルの一部を読める場所](hosts.md#上限)で使えます。

```ts
// sdb.config.ts
import { sqlite } from "static-db-builder/engine/sqlite"

indexes: {
  rounds: { sql: sqlite({ indexes: [["prefecture_code", "end_date"], ["subsidy_id"]] }) },
},
```

```ts
const rows = await db.rounds.sql(
  "select title, end_date from rounds where prefecture_code = ? and end_date >= ? order by end_date limit 10",
  ["13", "2026-12-25"],
)
```

### SQLite を用意する

アプリに `@journeyapps/wa-sqlite` をインストールします。

```sh
npm install @journeyapps/wa-sqlite
```

Node.js と Cloudflare Workers では、最初の検索の前に、SQLite の WASM ファイルを `useWasm()` に渡します。

```ts
// Node.js: ファイルのバイト列を渡す
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { useWasm } from "static-db-builder/engine/sqlite/client"

const file = createRequire(import.meta.url).resolve("@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm")
useWasm(await readFile(file))
```

```ts
// Cloudflare Workers: ファイルを import すると、Wrangler がモジュールとして渡す
import wasm from "@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"
import { useWasm } from "static-db-builder/engine/sqlite/client"

useWasm(wasm)
```

ブラウザでは、普通は `useWasm()` を呼ぶ必要はありません。WASM ファイルが見つからないというエラーが出るときは、ファイルを取得して渡します: `useWasm(await (await fetch(url)).arrayBuffer())`。

### インデックスを付ける

| 設定 | 説明 |
|---|---|
| `indexes` | よく使う条件の列。`[["prefecture_code", "end_date"], ["subsidy_id"]]` のように、SQLite のインデックスごとに列を書く。省略できる |

`where` で使う列から始まるインデックスがあると、読む量が少なくなります。ないと、テーブル全体を読みます。いちばんよく使う条件のインデックスを、最初に書いてください。行がその順番で保存されるので、読む量がさらに減ります。

### SQL を書くときの注意

- 利用者の入力は、必ず `?` の値として渡してください。利用者から受け取った SQL を実行すると、アプリが開いているほかのテーブルも読まれることがあります。
- SQL の中のテーブルの名前には、設定に書いた名前を使います。
- 1 つの SQL で使えるテーブルは 1 つです。ほかのテーブルとは結合できません。
- 読む量が 4 MiB を超えると、エラーで止まります。条件に合うインデックスを追加するか、3 つ目の引数に `{ maxReadBytes }` を渡して上限を増やします。
- 使える列は、整数、文字列、小数、真偽値です。真偽値は 0 と 1 になります。ほかの型の列は、設定の `select` で外します。
- データの書き換えはできません。
- 同時に呼んだ検索も、1 つずつ順番に実行します。

### 処理速度

検索の時間は、ほとんどが読む回数で決まります。クライアントは、読んだ部分を 32 MiB まで覚えています。サーバーでは、`db` を使い続けるか、`createClient` に [`memory`](client.md#リクエストの間でバージョンを再利用する) を渡してください。

東京の Cloudflare Workers で、R2 に置いた 13 MB のファイルを検索した結果です（SDB 0.17.0）。

| | `memory` なし | `memory` あり |
|---|---|---|
| 8 回読む検索の時間 | 約 0.3 秒 | 2 回目から、読み取りなし |
| CPU 時間の中央値 | 9 ms | 2 ms |
| 40 件を同時に送ったときの CPU 時間の最大 | 118 ms | 17 ms |

1 回の読み取りは約 25 ms、Worker のサイズは gzip 後 829 KiB、起動時間は 19 ms でした。Workers の無料プランでは、1 つのリクエストで使える CPU 時間が 10 ms なので、有料プランで使ってください。

## 配列の範囲を読む

`static-db-builder/engine/zarr` の `grid()` は、格子状に並んだ値のうち、指定した範囲を読みます。標高、メッシュごとの人口、時点と場所ごとの数値などに使います。

テーブルの 1 行を、格子の 1 つのマスにします。マスの位置を 0 以上の整数の列に入れ、`axes` に書きます。1 つ目の引数には、値の列を書きます。

このエンジンは試験中です。

```ts
// sdb.config.ts
import { grid } from "static-db-builder/engine/zarr"

indexes: {
  meshes: { population: grid("population", { axes: ["y", "x"] }) },
},
```

```ts
// 行 100〜199、列 40〜79
const { shape, data } = await db.meshes.population([100, 200], [40, 80])
// shape: [100, 40]、data: 4,000 個の値が行ごとに並んだ Float32Array
```

### 緯度と経度から位置を作る

テーブルに緯度と経度しかないときは、[`views()`](../guides/tables.md#sql-でテーブルを作る) で位置の列を作ります。次の例は、北緯 20 度、東経 122 度を起点に、0.01 度ごとのマスに分けます。

```ts
// sdb.config.ts
source: views(parquet({ points: "points.parquet" }), {
  meshes: `select floor((latitude - 20) / 0.01)::integer as y, floor((longitude - 122) / 0.01)::integer as x,
      sum(population)::float as population
    from points group by all`,
}),
```

アプリでも、同じ式で範囲を計算します。

```ts
const cell = (latitude: number, longitude: number) =>
  [Math.floor((latitude - 20) / 0.01), Math.floor((longitude - 122) / 0.01)] as const
const [south, west] = cell(35.6, 139.7)
const [north, east] = cell(35.7, 139.8)
const { shape, data } = await db.meshes.population([south, north + 1], [west, east + 1])
```

| 設定 | 説明 | 既定値 |
|---|---|---|
| `axes` | マスの位置を入れた列 | 必須 |
| `chunks` | 1 つのファイルに入れるマスの数。軸ごとに書く | すべての軸で `256` |
| `maxCells` | 1 回に読めるマスの数の上限。超えると、読む前にエラーになる | `4194304`（16 MiB） |

- 行のないマスと、格子の外のマスは `NaN` になります。
- 値は 32 ビットの浮動小数点数で保存します。
- 同じ位置に 2 つの行があるとき、位置が負のとき、値か位置が NULL のときは、ビルドが止まります。
- ファイルの数が置く場所の上限を超えてビルドが止まるときは、`chunks` を大きくしてください。行のない部分は、ファイルを作りません。
- ファイルは [Zarr](https://zarr.dev/) v3 の形式です。`zarr/<テーブル>/<検索>/` にあり、ほかの Zarr のライブラリでも読めます。

## PMTiles のファイルからタイルを読む

`static-db-builder/engine/pmtiles` の `pmtiles()` は、[PMTiles](https://docs.protomaps.com/pmtiles/) のファイルから、アプリがタイルを 1 枚ずつ読めるようにします。地図、標高、道路網などのタイルに使えます。[ファイルの一部を読める場所](hosts.md#上限)で使えます。

元データのテーブルには、PMTiles のファイル 1 つにつき 1 行を書きます。次の例では、`name` 列にタイルの名前、`file` 列にファイルのパスが入っています。

```ts
// sdb.config.ts
import { pmtiles } from "static-db-builder/engine/pmtiles"

indexes: {
  tilesets: { tiles: pmtiles("name", { file: "file", from: "https://example.com/tiles/" }) },
},
```

検索の結果を、[pmtiles](https://www.npmjs.com/package/pmtiles) ライブラリの `PMTiles` に渡して、タイルを読みます。

```ts
import { PMTiles } from "pmtiles"

const roads = new PMTiles(db.tilesets.tiles("roads"))
const tile = await roads.getZxy(12, 3638, 1612)
```

| 設定 | 説明 |
|---|---|
| `file` | ファイルのパスか URL の列。必須 |
| `from` | `file` のパスの起点にするフォルダか URL |
| `sha256` | ファイルの SHA-256 の列。ファイルの内容が一致しないと、ビルドが止まる |
| `metadata` | タイルの形式を確認するための項目。`{ spec: "my-tiles/1" }` のように書く。PMTiles のメタデータの値が違うと、ビルドが止まる。アプリも、違う値で作ったインデックスを読まない |

- ファイルは変換せずにコピーします。
- 1 つのバージョンに、すべてのファイルが入ります。ファイルが大きいときは、[古いバージョンを消して](../guides/deploy.md)、保存する量を減らしてください。
- サーバーでは、`new PMTiles(source, cache)` のように、リクエストの間で同じキャッシュを渡すと、読む回数が減ります。バージョンが変わっても、同じキャッシュを使えます。
- `createClient` に `files` を渡すときは、`range` も渡します。
