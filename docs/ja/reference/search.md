---
description: indexes に書く検索の関数と、その設定。
sidebar:
  order: 2
---

# 検索の関数

次の関数を、`indexes` のテーブルごとに書きます。特に書いていないものは `static-db-builder/engine/parquet` から読み込みます。

| 書き方 | 返すもの |
|---|---|
| `exact("id")` | 列の値が一致する行 |
| `prefix("title")` | 列の値が入力で始まる行 |
| `contains("title")` | 列の値に入力が含まれる行。入力は 2 文字以上 |
| `inverted("title")` | 入力から作った語のどれかを含む行と、その行に一致した語。[似た文字列を検索する](../guide/similar.md)を参照 |
| `covers("geometry")` | 指定した緯度と経度を含む区域。[位置で検索する](../guide/places.md)を参照 |
| `all()` | すべての行 |
| `query()` | 呼び出すときに渡した条件に合う行。[自由な条件で検索する](../guide/tables.md#自由な条件で検索する)を参照 |
| `static-db-builder/engine/sstable` の `exact("id")` | 列の値が一致する行を、1 つのファイルの一部から。試験中。[キー順に並べた 1 つのファイルから検索する](#キー順に並べた-1-つのファイルから検索する)を参照 |
| `static-db-builder/engine/pmtiles` の `pmtiles("name", { … })` | テーブルに載せた PMTiles のファイルを、名前で開く。[PMTiles のファイルからタイルを読む](#pmtiles-のファイルからタイルを読む)を参照 |
| `static-db-builder/engine/vector` の `nearest("embedding")` | ベクトルが入力に近い行を、近い順に。試験中。[近いベクトルを検索する](#近いベクトルを検索する)を参照 |
| `static-db-builder/engine/sqlite` の `sqlite({ … })` | アプリが書いた SQL の結果の行を、SQLite のファイルから。試験中。[SQL でテーブルを検索する](#sql-でテーブルを検索する)を参照 |
| `static-db-builder/engine/zarr` の `grid("height", { axes: ["y", "x"] })` | 配列のうち、指定した範囲のセルの値。試験中。[配列の範囲を読む](#配列の範囲を読む)を参照 |
| `static-db-builder/engine/pagefind` の `pagefind({ … })` | 語が一致する行を、関連の強い順に。[記事を検索する](../guide/articles.md)を参照 |

## 共通の設定

`exact`、`prefix`、`all`、`query` では `order` と `layout`、`covers` では `layout` を使えます。`prefix` では `normalize` も使えます。`contains` と `inverted` では、次の設定をすべて使えます。ただし、`select` と `position` を使えるのは `contains` だけです。

- `filterBy` には、文字列の列を 1 つ指定します。その列の値は、検索するときに `where` で渡せます。`where: { category: ["音響", "小物"] }` のように複数の値を渡すと、どれかに一致する行を返します。件数の多い語は `filterBy` の値ごとにファイルを分けるので、`where` を付けると読取量が減ります。
- `contains` と `inverted` は、列の値を短い語に分けた転置インデックスを使います。分け方は `tokenize` で選びます。`"bigram"`（既定）は 2 文字ずつ、`"trigram"` は 3 文字ずつ、1 文字ずらしながら分けます。`trigram` は 1 語に一致する行が減る代わりに、語の種類が増え、`contains` の入力は 3 文字以上になります。
- `contains` に `select` を指定すると、並べた列だけを返します。例: `contains("body", { select: ["id"] })`。インデックスには、語ごとの文の複製の代わりに語の出現位置を入れるので、容量が小さくなり、検索で語の辞書を読む必要もなくなります。アプリに必要なのが ID だけの場合や、文を別の場所から取得する場合に使います。検索では、入力の 2 文字ごと（`trigram` では 3 文字ごと）に約 1 語分のファイルを、同時に読みます。`select` に検索する列は指定できず、`filterBy`、`document`、`layout.dictionary` とは一緒に使えません。`preload` は使えません。
- `select` と一緒に `position` を指定すると、最初に一致した位置より前の文字数を、指定した名前で結果に加えます。`contains("title", { select: ["id"], position: "at" })` では、入力で始まるタイトルの結果が `{ id: "001", at: 0 }` になります。文字数は `normalize` の変換後の文字で数えるので、元の文字列を切り出す位置には使えません。
- `normalize` には、文字を比較する前にかける変換を順に並べます。検索語と元データの両方に同じ変換をかけます。返す行の文字は元のままです。`contains`、`inverted`、`prefix` の既定は `["nfkc", "lowercase"]` で、`ｽﾋﾟｰｶｰ` で「スピーカー」が、`SPEAKER` で「Speaker」が見つかります。元の文字のまま比較するには `normalize: []` と書きます。

  | 変換 | 内容 |
  |---|---|
  | `"nfkc"` | Unicode の NFKC 正規化。全角と半角などを統一する。`①` と `1`、`㈱` と `(株)` も同じ文字になる |
  | `"lowercase"` | 小文字にする |

  `inverted` の `terms()` が返す語も変換後の文字になるので、比較する側の文字列も変換してください。`prefix` は変換後の文字の順に行を並べます。インデックスには変換後の文字の列が加わりますが、検索の結果には含まれません。`exact` は変換しません。
- 1 つの文書が複数の行に分かれている場合は、`document` に文書を表す列を指定します。
- `order` には、行の並べ替えに使う列名か DuckDB の式を、`order: ["price", "id"]` のように並べます。
- `contains` と `prefix` を呼び出すときに `limit` を渡すと、返す行の数の上限を決められます。例: `db.items.search("スピーカー", { limit: 20 })`。渡さないと、一致した行をすべて返します。どちらの場合も、読むファイルは同じです。`prefix` は列の順に行を返し、`order` は文字列が同じ行の順番を決めます。`contains` は `order` の順に返します。ただし、多くの行に出る語のファイルを `filterBy` の値で分けた場合は、値のグループごとに続けて返します。独自の点数で行を選ぶときは、`limit` を渡さずにすべての行を並べ替えてください。
- 完全一致で見つからないときだけ `contains` で検索する場合は、完全一致と同時に `db.items.search.preload(text)` を呼ぶと、語の辞書を先に読めます。
- `layout` は、インデックスのファイルの書き方を変えます。検索の結果は変わりません。既定では、デプロイ先の上限とデータの量からビルドが決めます。`sdb optimize` が候補を測って勧めた場合に使います。

  | 項目 | 使える検索 | 内容 |
  |---|---|---|
  | `buckets` | `all` と `query` 以外 | ファイルを分ける数。増やすと、1 回に読む量が減り、ファイルが増える |
  | `zstdLevel` | すべて | 圧縮のレベル。1〜22 |
  | `fileList` | `prefix` | 検索が最初に読むファイルの一覧。`"whole"` は 1 つにまとめ、`"paged"` は分ける |

  `contains` と `inverted` は、語の辞書と、語ごとの行を別のファイルに書きます。`inverted("title", { layout: { dictionary: { buckets: 4 }, postings: { zstdLevel: 9 } } })` のように、`dictionary` と `postings` に分けて書きます。`filterBy` を使う場合、件数の多い語の行はその値ごとに分かれ、`buckets` はほかの行だけに効きます。

## query() の条件

[自由な条件で検索する](../guide/tables.md#自由な条件で検索する)にない条件と、細かい動作です。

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

[SQL で集計や結合をする](../guide/tables.md#sql-で集計や結合をする)の補足です。

- 使える構文は、[Squirreling の README](https://github.com/hyparam/squirreling) にあります。
- `${max}` のように埋め込んだ値は、SQL の文字列にはつながず、値として渡します。
- 結果の型は SQL から決まりません。型が必要なときは `db.sql<型>` と書きます。
- 件数と整数の合計は `number` で返します。2 の 53 乗を超える合計には誤差が出ます。
- 並べ替えると、空欄の行は最後になります。
- 絵文字などの U+FFFF を超える文字と、全角英数字などの U+E000 から U+FFFF の文字が混ざる列では、並び順が `query()` や DuckDB と違います。

## 複数の値をまとめて検索する

どちらのエンジンの `exact()` にも `many()` があります。値の一覧を渡すと、そのどれかに一致する行をまとめて返します。

```ts
const rows = await db.items.byId.many(["a1", "a2", "b7"])
```

- 値ごとに検索を呼ぶより、読む回数が減ります。Parquet のエンジンは、1 つのファイルに複数の値があっても、そのファイルを 1 回だけ読みます。キー順に並べた 1 つのファイルから検索するエンジンは、隣り合う部分を 1 回でまとめて読みます。同じ地域のメッシュコードのように並び順の近い値なら、数回の読み取りで済みます。
- 行の無い値は結果に含まれず、同じ値を 2 回渡しても行は 1 回だけ返ります。値と値の間の行の順序は決まっていないので、列の値で分けて使ってください。

## キー順に並べた 1 つのファイルから検索する

このエンジンは試験中です。`static-db-builder/engine/sstable` の `exact()` は、行を列の値の順に並べて 1 つのファイルに書き、一致する行を含む部分だけを読みます。返す行は、Parquet のエンジンの `exact()` と同じです。範囲を指定して読める `r2()`、`s3()`、`objectStorage()` で使えます。

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/sstable"

indexes: { items: { byId: exact("id") } },
```

```ts
const rows = await db.items.byId("a1")
```

ファイルの一部を読みます。`from` に渡せる場所は、どれもこの読み方に対応しています。`files` を自分で書く場合は、`range` も書きます。詳しくは[HTTP で読む](client.md#http-で読む)と[Cloudflare Workers で R2 から読む](client.md#cloudflare-workers-で-r2-から読む)にあります。

- 検索 1 つにつき、データのファイル `data.sst` とインデックスのファイル `index.zst` を作ります。Parquet のエンジンの `exact()` は行数に応じてファイルの数が増えます。このエンジンでは行数が増えてもファイルの数は変わりません。
- 最初の検索でインデックスを全部読み、同じクライアントで使い続けます。2 回目以降は、1 回の検索で `data.sst` の一部を 1 回読みます。インデックスは、行の合計が大きいほど大きくなります。クライアントは検索のたびに作らず、再利用するか、`createClient` に [`memory`](client.md#リクエストの間でバージョンを再利用する) を渡してください。
- 列は文字列、`integer`、`bigint` のどれかで、空の値を含められません。同じ値の行が複数ある場合、返す順序は決まっていません。
- Workers の静的アセットのように範囲を指定して読めないデプロイ先では、ビルドを止めます。
- 数百キロバイトの BLOB のような大きい行を扱えます。[`limits.maxReadBytes`](config.md) を、最も大きい行のサイズ以上にしてください。
- ファイルの形式は SDB 独自のもので、次のリリースで変わることがあります。形式が変わったときは、インデックスを作り直します。

## 近いベクトルを検索する

このエンジンは試験中です。`static-db-builder/engine/vector` の `nearest()` は、渡したベクトルに近いベクトルを持つ行を返します。列は実数のリストで、すべての行で長さが同じである必要があります。文章の埋め込みや、場所の指標の組などを入れます。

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

`features` は、列と同じ長さの数値の配列です。文章や画像から検索する場合は、列を作ったのと同じモデルで、アプリが計算します。テーブルのある行に似た行を検索する場合は、別の検索でその行を取得し、そのベクトルを渡します。

```ts
// indexes.areas に、similar と並べて byCode: exact("code") を書いた場合
const [area] = await db.areas.byCode("13101")
const hits = await db.areas.similar(area.features, { limit: 6 })
// 最初の結果は、距離 0 のその行自身
```

| 設定 | 説明 | 既定値 |
|---|---|---|
| `metric` | `"cosine"` は向きを比較し、長さを無視する。`"euclidean"` は直線距離 | `"cosine"` |

- アプリは最初の検索の前にすべてのベクトルを読み、入力と全件を比較します。そのため、答えは正確です。16 個の数からなるベクトル 22 万件で、サイズは 13 MiB、1 回の検索は約 20 ミリ秒です。件数が多い場合やベクトルが長い場合は、先にサイズと時間を確認してください。
- そのあとの検索は、返す行だけを読みます。返す件数は `limit` で指定し、既定値は 10 です。
- ベクトルは 32 ビットの浮動小数点数で保存します。返す行のベクトルも、その精度です。
- 距離が同じ行は、どのビルドでも同じ順で返ります。
- ベクトルの無い行、長さの違うベクトル、NULL・NaN・無限大を含むベクトルがあると、ビルドを止めます。`"cosine"` では、すべて 0 のベクトルでも止めます。
- デプロイ先は、ファイルの一部を返せる必要があります。
- ファイルの形式は SDB 独自のもので、次のリリースで変わることがあります。形式が変わったときは、インデックスを作り直します。

## SQL でテーブルを検索する

このエンジンは試験中です。`static-db-builder/engine/sqlite` の `sqlite()` は、テーブルを [SQLite](https://www.sqlite.org/) のファイルに書き出し、アプリがそのファイルに SQL を実行します。SQLite は、ファイルのうちクエリに必要なページだけを読みます。訪問者が条件を自由に組み合わせる絞り込みのように、検索の条件を前もって決められない場合に使います。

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

アプリに `@journeyapps/wa-sqlite` をインストールします。このエンジンは SQLite を WebAssembly で動かします。最初のクエリの前に、そのファイルを `useWasm()` で渡します。

```sh
npm install @journeyapps/wa-sqlite
```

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

ブラウザーでは、バンドラーがこのファイルをスクリプトと同じ場所で配信していれば、SQLite が自分で取得するので `useWasm()` は必要ありません。そうでない場合は、ファイルを取得してバイト列を渡します: `useWasm(await (await fetch(url)).arrayBuffer())`。

| 設定 | 説明 |
|---|---|
| `indexes` | 省略可。インデックスごとの列。`[["prefecture_code", "end_date"], ["subsidy_id"]]` のように書く。条件がインデックスの列の先頭から始まるクエリは、読む量が少なくなる。条件に合うインデックスが無いクエリは、テーブル全体を読む |

- 行は、最初のインデックスの順に保存します。最もよく使う条件のインデックスを最初に書くと、1 つのクエリが返す行がファイルの中で隣り合います。
- SQL で使うテーブルの名前は、設定のテーブルの名前です。テーブルごとに別のファイルになるので、1 つのクエリが読めるのは 1 つのテーブルです。
- SQL はアプリの中に書き、利用者の入力は `?` の値としてだけ渡してください。利用者から受け取った SQL を実行すると、アプリが開いている別のテーブルも読まれることがあります。
- 4 MiB より多く読んだクエリは、エラーで止まります。条件に合うインデックスを追加するか、3 番目の引数に `{ maxReadBytes }` を渡します。
- 使える列は integer、bigint、text、real、boolean です。boolean は 0 と 1 で保存します。それ以外の列は `select` で外します。
- ファイルは読み取り専用です。書き換える文は失敗します。
- クライアントは、読んだ部分を 32 MiB まで保持します。同じ部分が必要クエリは、何も読みません。サーバーでは、クライアントを 1 つ作って使い続けるか、`createClient` に [`memory`](client.md#リクエストの間でバージョンを再利用する) を渡します。`memory` を渡すと、リクエストごとのクライアントが、読んだ部分と開いたファイルを共有します。
- クエリは、呼び出した順に 1 つずつ実行します。
- クエリの時間は、ほぼ読み取りの回数で決まります。バージョン 0.17.0 を東京の Cloudflare Workers で、13 MB のファイルを R2 に置いて測ると、1 回の読み取りは約 25 ms でした。8 回読み取るクエリは、リクエストごとにクライアントを作ると約 0.3 秒かかり、`memory` を渡すと同じクエリの 2 回目からは読み取りが不要でした。Worker は gzip 後 829 KiB、起動時間は 19 ms でした。
- Workers の無料プランで 1 つのリクエストが使える CPU 時間は 10 ms です。同じ計測で、クライアントを作るリクエストの半分は 9 ms 以上を使い、40 件を同時に送ったときの最大は 118 ms でした。`memory` を渡すと半分は 2 ms 以下で、最大は 17 ms でした。有料プランで使ってください。
- デプロイ先は、ファイルの一部を返せる必要があります。

## 配列の範囲を読む

このエンジンは試験中です。`static-db-builder/engine/zarr` の `grid()` は、列を配列にして、指定した範囲のセルを読みます。テーブルの 1 行が 1 つのセルになります。`axes` の列にはセルの位置を 0 以上の整数で入れ、最初の引数には値の列を指定します。標高、メッシュごとの人口、時点と場所ごとの系列のように、規則的な格子に並ぶ値に使います。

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

テーブルに位置の列が無く座標がある場合は、[`views()`](../guide/tables.md#sql-でテーブルを作る) で位置の列を作ります。次の例は、北緯 20 度・東経 122 度から数えた 0.01 度のセルに点を入れます。アプリは、読む範囲について同じ式で番号を計算します。

```ts
// sdb.config.ts
source: views(parquet({ points: "points.parquet" }), {
  meshes: `select floor((latitude - 20) / 0.01)::integer as y, floor((longitude - 122) / 0.01)::integer as x,
      sum(population)::float as population
    from points group by all`,
}),
```

```ts
const cell = (latitude: number, longitude: number) =>
  [Math.floor((latitude - 20) / 0.01), Math.floor((longitude - 122) / 0.01)] as const
const [south, west] = cell(35.6, 139.7)
const [north, east] = cell(35.7, 139.8)
const { shape, data } = await db.meshes.population([south, north + 1], [west, east + 1])
```

| 設定 | 説明 | 既定値 |
|---|---|---|
| `axes` | 各軸の位置を入れた列。必須 | |
| `chunks` | 各軸で、1 つのファイルに入れるセルの数。読み取りは、範囲にかかるファイルをすべて取得する | すべての軸で `256` |
| `maxCells` | 1 回の読み取りで返せるセルの数。これより多いセルの読み取りは、ファイルを取得する前に失敗する | `4194304`（16 MiB） |

- 値は 32 ビットの浮動小数点数で保存します。行の無いセルは `NaN` で、軸の終わりを超えたセルも `NaN` です。
- 行が 1 つも無い部分はファイルを作りません。そのため、大半が空の配列は小さいままです。
- 同じ位置の行が 2 つある場合、位置が負の場合、値か位置が NULL の場合は、ビルドを止めます。
- ファイルは [Zarr](https://zarr.dev/) v3 の配列で、チャンクは zstd で圧縮します。ビルドのフォルダの `zarr/<表>/<検索>/` に置きます。ほかの Zarr のライブラリからも読めます。
- ファイルの数は、デプロイ先の上限に数えます。上限でビルドが止まったら、チャンクを大きくしてください。

## PMTiles のファイルからタイルを読む

`static-db-builder/engine/pmtiles` の `pmtiles()` は、[PMTiles](https://docs.protomaps.com/pmtiles/) のファイルをインデックスに置き、アプリから 1 枚ずつタイルを読めるようにします。タイルの内容は、地図、標高、道路網など何でも構いません。テーブルには、ファイル 1 つにつき 1 行を書きます。

```ts
// sdb.config.ts
import { pmtiles } from "static-db-builder/engine/pmtiles"

indexes: {
  tilesets: { tiles: pmtiles("name", { file: "file", from: "https://example.com/tiles/" }) },
},
```

検索は、[pmtiles](https://www.npmjs.com/package/pmtiles) のライブラリに渡す読み取り元を返します。

```ts
import { PMTiles } from "pmtiles"

const roads = new PMTiles(db.tilesets.tiles("roads"))
const tile = await roads.getZxy(12, 3638, 1612)
```

| 設定 | 説明 |
|---|---|
| `file` | ファイルのパスか URL の列。必須 |
| `from` | `file` のパスの起点にするフォルダか、その URL |
| `sha256` | ファイルの SHA-256 の列。一致しないファイルがあると、ビルドを止める |
| `metadata` | すべてのファイルのメタデータにあるはずの項目。`{ spec: "my-tiles/1" }` のように書く。違うファイルがあるとビルドを止める。別の値で作ったアプリは、このインデックスを開かない。アプリが知らない形式のタイルを読まないようにするときに使う |

- ファイルは変換せずにコピーします。ヘッダーと最初のディレクトリはマニフェストにも入れるので、ファイルを開くための通信は起きません。大きいファイルにはその先のディレクトリもあり、タイルに必要になったときにライブラリが読みます。
- 読んだディレクトリはライブラリが持ち続けます。リクエストをまたいで使うときは、`new PMTiles(source, cache)` のように同じキャッシュを渡します。読み取り元のキーは内容から作るので、バージョンが変わっても同じキャッシュを使えます。
- 範囲を指定して読める `r2()`、`s3()`、`objectStorage()` などで使えます。Workers の静的アセットのように読めないデプロイ先では、ビルドを止めます。`files` を自分で書く場合は、`range` も書きます。
- 変わらなかったファイルも、バージョンごとに 1 つずつ置きます。古いバージョンは `sdb versions prune` で消します。
