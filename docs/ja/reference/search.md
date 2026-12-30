---
description: indexes に設定する検索関数とそのオプション・動作のリファレンス。
sidebar:
  order: 2
---

# 検索関数

`sdb.config.ts` の `indexes` にテーブルごとに設定する検索関数の一覧です。import パスを記載していないものは `static-db-builder/engine/parquet` から import します。エンジンの選び方は[エンジンの比較](../guides/engines.md)を参照してください。

| 検索関数 | 返す結果 |
|---|---|
| `exact("id")` | 列の値が入力と一致する行 |
| `prefix("title")` | 列の値が入力で始まる行 |
| `contains("title")` | 列の値に入力が含まれる行（入力は 2 文字以上） |
| `inverted("title")` | 入力と類似した文字列を持つ行と一致したトークン。[あいまい検索](../guides/similar.md)を参照 |
| `covers("geometry")` | 指定した緯度・経度を含む区域。[地理空間検索](../guides/places.md)を参照 |
| `all()` | テーブルの全行 |
| `query()` | 実行時に渡した条件に合う行。[自由な条件で検索する](../guides/tables.md#自由な条件で検索する)を参照 |
| `static-db-builder/engine/sstable` の `exact("id")` | 1 つのソート済みファイルでの完全一致検索。頻繁に更新する大きいテーブル向け（試験中）。[キー順に並べた 1 つのファイルから検索する](#キー順に並べた-1-つのファイルから検索する)を参照 |
| `static-db-builder/engine/pmtiles` の `pmtiles("name", { … })` | PMTiles アーカイブのタイル。[PMTiles のファイルからタイルを読む](#pmtiles-のファイルからタイルを読む)を参照 |
| `static-db-builder/engine/vector` の `nearest("embedding")` | 入力ベクトルに近い行を近い順に返す（試験中）。[近いベクトルを検索する](#近いベクトルを検索する)を参照 |
| `static-db-builder/engine/sqlite` の `sqlite({ … })` | 大きいテーブルに対する SQL クエリ結果（試験中）。[SQL でテーブルを検索する](#sql-でテーブルを検索する)を参照 |
| `static-db-builder/engine/zarr` の `grid("height", { axes: ["y", "x"] })` | 多次元配列（グリッド）の指定範囲（試験中）。[配列の範囲を読む](#配列の範囲を読む)を参照 |
| `static-db-builder/engine/pagefind` の `pagefind({ … })` | 全文検索の結果を関連度順に返す。[全文検索](../guides/articles.md)を参照 |

## 共通の設定（Parquet エンジン）

`static-db-builder/engine/parquet` の検索関数の第 2 引数に指定する設定です（`all()` と `query()` では第 1 引数）。

| 設定 | 対象関数 | 説明 |
|---|---|---|
| [`order`](#結果の順番と件数) | `exact`、`prefix`、`contains`、`inverted`、`all`、`query` | 結果の並び順 |
| [`postingRows`](#部分一致検索のページネーション) | `contains` | トークンごとの候補リストを何行ずつに分けるか |
| [`filterBy`](#絞り込み) | `contains`、`inverted` | クエリ時に `where` で絞り込む列 |
| [`normalize`](#大文字と小文字全角と半角) | `prefix`、`contains`、`inverted` | インデックス作成・クエリ時の文字正規化 |
| [`tokenize`](#文字列の分け方) | `contains`、`inverted` | n-gram 分割の文字数 |
| [`document`](#文字列の分け方) | `contains`、`inverted` | 1 文書が複数行に分かれている場合の文書識別列 |
| [`select`、`position`](#一部の列だけを返す) | `contains` | 返す列の絞り込みと一致位置の付与 |
| [`access`](#あいまい検索と地理空間検索の設定) | `inverted` | クエリ最適化ヒント（`termsPerQuery`、`readAhead`、`unfilteredDf`） |
| [`level`](#あいまい検索と地理空間検索の設定) | `covers` | 空間グリッドの解像度（1〜15、既定値 `15`） |
| [`layout`](#ファイルの分け方) | すべて | ファイル分割と圧縮の上書き設定 |

### 結果の順番と件数

`order` には列名または DuckDB 式を優先順に指定します（例: `order: ["price", "id"]`）。

`contains` と `prefix` のクエリ時に `limit` を渡すと返却件数を制限できます。省略すると一致した全行を返します。

```ts
await db.items.search("スピーカー", { limit: 20 })
```

- `prefix` は検索対象列の順に返します。`order` は同値行の並び順だけを決めます。
- `contains` は `order` 順に返しますが、`filterBy` を指定していて出現頻度の高いトークンでは `filterBy` の値ごとにまとまって返ることがあります。
- 独自の順序で上位行を取得したい場合は `limit` を渡さず全行をソートしてから切り出してください。

### 部分一致検索のページネーション

Parquet の `contains()` で `select` を省略すると、`db.items.search.page(text, { limit, where, cursor, signal })` を使えます。`limit` には正の整数を指定します。`where`、`cursor`、`signal` は省略できます。

- `rows` には最大 `limit` 件の検索結果が入ります。SDB はさらに 1 件の一致を探し、次のページがあるかどうかを `hasMore` で返します。
- `nextCursor` はメモリ上で保持するオブジェクトです。同じ検索関数に同じ検索語と絞り込み条件で渡してください。シリアライズはできません。最終ページでは `hasMore` が `false`、`nextCursor` が `undefined` になります。

`postingRows` を省略すると候補リストを分割しません。`postingRows: "auto"` を指定すると、ビルド時に表の一部を圧縮して測り、次のように大きさを決めます。

- 候補が多いリストは、往復 1 回に見合う大きさに分割します。多くの場合は 256〜1,024 件ずつです。列の多い表では件数を減らします。
- 短いリストをまとめたファイルと、トークンの辞書のファイルには、行が 0 件のファイルのサイズと同じくらいの量の行を入れます。
- ファイル数がホストの上限を超える場合は、上限に収まるまで 1 ファイルあたりの行を増やします。

日本語、中国語、韓国語のように文字の種類が多いテキストでは、`"auto"` を指定しない場合の数倍のファイルができることがあります。その代わり、1 回の検索で読み取る量は減ります。分割する件数を自分で決めるときは、`postingRows` に正の整数を指定して再ビルドします。この値は候補が多いリストだけに適用され、まとめて保存するファイルは既定の大きさのままです。値を小さくすると、先頭ページの読み取り量を抑えられる一方、ファイル数が増えます。実際の検索例に合う値は [`sdb optimize`](../guides/optimize.md) で比較できます。

絞り込みを使う場合、候補を分割すると複数の値が同じファイルに入ることがあります。絞り込みの値ごとに頻出語の候補を分けるには `postingRows` を省略します。

保存形式は Parquet V2 です。候補が多く、リストを分割した場合は、ファイル数の上限に余裕があれば分割した単位ごとに専用ファイルを作ります。短いリストは複数まとめて保存します。専用ファイルは連番です。検索時に、トークンの辞書から候補数と先頭のファイル番号をまとめて読み取ります。`"auto"` では、長い語を検索するとき、辞書は最初に最大 6 ファイルだけ読み取ります。HTTP/1.1 では、ブラウザーが 1 つのホストに同時に張る接続が 6 本ほどに限られるためです。見つかったトークンの候補数がどれも 1 回の分割単位を超える場合だけ、残りの辞書も読み取ります。候補の少ないトークンが見つかれば、その後の読み取り回数を減らせるためです。候補の全文を検索語と照合するので、検索結果は変わりません。`postingRows` は `select`、`document` と併用できません。

件数を制限しない検索では、最大 32 個の候補ファイルを並列に読みます。`limit` を指定した検索とページ送りでは、読み込み済みの候補を使い、足りなければまず 1 つ読みます。その後も足りない場合は、同時に読む数を 2、4、8 と最大 32 まで増やします。ページに収まらなかった候補は次のページで再利用します。

自動設定でも手動設定でも、並び順の記録用に列名 `sdb_rank` が予約されます。`where` を指定すると、該当する値がない候補のまとまりを読み飛ばします。一致する行が少ない場合は、候補をすべて読むことがあります。最終ページまで読むと、分割前の検索より読み取りデータ量が増える場合もあります。[ページごとの表示例](../guides/tables.md#部分一致の結果をページごとに表示する)も参照してください。

### 入力が変わったら検索を中止する

Parquet の `contains()` では、検索時に `signal` を渡せます。`page()` と `preload()` でも使えます。入力が変わったら、前の検索に使った `AbortController` の `abort()` を呼びます。

```ts
let active: AbortController | undefined

async function find(text: string) {
  active?.abort()
  active = new AbortController()
  const { signal } = active
  try {
    return await db.items.search.page(text, { limit: 20, signal })
  } catch (error) {
    if (!signal.aborted) throw error
  }
}
```

中止すると、検索の Promise は `signal.reason` で拒否されます。ほかの検索が同じファイルを読んでいる間は、その通信を続けます。ページの取得をやり直すときは、同じカーソルと新しいシグナルを渡せます。

### 絞り込み

`filterBy` に文字列列を 1 つ指定すると、クエリ時に `where` で絞り込めます。配列を渡すといずれかに一致する行を返します。

```ts
await db.items.search("スピーカー", { where: { category: ["音響", "小物"] } })
```

### 大文字と小文字、全角と半角

既定（`normalize: ["nfkc", "lowercase"]`）では `contains`、`inverted`、`prefix` は大文字・小文字および全角・半角を区別しません（`ｽﾋﾟｰｶｰ` で「スピーカー」、`SPEAKER` で「Speaker」がヒットします）。返却される行の文字列は元のまま保持されます。区別する場合は `normalize: []` を指定します。

| 値 | 説明 |
|---|---|
| `"nfkc"` | Unicode NFKC 正規化（全角・半角のほか `①` と `1`、`㈱` と `(株)` なども同一視） |
| `"lowercase"` | 大文字と小文字を同一視 |

- `exact` は常に正規化なしで比較します。
- `inverted` の `terms()` が返すトークンは正規化済みです。ほかの文字列と比較する際は同様に正規化してください。

### 文字列の分け方

`contains` と `inverted` は文字列を n-gram に分割してインデックスを構築します。`tokenize` で分割単位を指定します。

| 値 | 分割方法 | 用途 |
|---|---|---|
| `"bigram"`（既定値） | 1 文字ずつずらして 2 文字単位 | 2 文字のクエリにも対応する場合 |
| `"trigram"` | 1 文字ずつずらして 3 文字単位 | 行数が多く 2 文字ではヒット数が多すぎる場合。`contains` の入力は 3 文字以上になる |

1 つの文書が複数行に分かれている場合は、文書を識別する列を `document` に指定します。

完全一致で見つからない場合のみ `contains` にフォールバックする構成では、完全一致クエリと同時に `db.items.search.preload(text)` を呼ぶことで待ち時間を短縮できます。

### 一部の列だけを返す

`contains` に `select` を指定すると、指定した列だけを保持・返却し（例: `contains("body", { select: ["id"] })`）、インデックスサイズを抑えられます。ID だけ必要な場合や本文を別経路で取得する場合に有効です。

`position` を併せて指定すると、最初に見つかった 0 始まりの文字位置を指定したプロパティ名で付与します。たとえば `contains("title", { select: ["id"], position: "at" })` で先頭に一致した行は `{ id: "001", at: 0 }` になります。

- 検索対象の列自身は `select` に含められません。
- `filterBy`、`document`、`layout.dictionary`、`preload` とは併用できません。
- `position` は `normalize` 適用後の文字数で数えるため、元の文字列の切り出し位置には使えません。

### あいまい検索と地理空間検索の設定

- **`inverted(column, { access })`**: 検索結果を変えずに読み取り効率を調整します（使い方は[あいまい検索](../guides/similar.md)を参照）。
  - `termsPerQuery`: 1 クエリあたりのトークン数の目安（既定値: `8`）。
  - `readAhead`: `true` にすると、`terms(text)` で一致トークン数が `termsPerQuery` 以下の場合に投稿データを先読みして `matches()` の待ち時間を減らす（既定値: `false`）。
  - `unfilteredDf`: `where` なしで検索するトークンの最大文書頻度（`df`）。これを超えて 1 回の読み取りに収まらないトークンを `filterBy` ごとに分割する（既定値: `1`、`filterBy` 指定時のみ有効）。
- **`covers(column, { level })`**: 空間グリッドの解像度を `1`〜`15` で指定します（既定値: `15`、小さいほどセルが大きくなる）。[地理空間検索](../guides/places.md)を参照してください。

### ファイルの分け方

`layout` は検索結果を変えずに Parquet インデックスのファイル分割と圧縮設定を上書きします。通常は配信先の上限とデータ量から自動決定されるため、[`sdb optimize`](../guides/optimize.md) の提案がある場合に指定してください。

| 設定 | 対象関数 | 説明 |
|---|---|---|
| `buckets` | `all`・`query` 以外 | 分割ファイル数。増やすとクエリあたりの読み取りデータ量が減り、ファイル数が増える |
| `zstdLevel` | すべて | Zstandard 圧縮レベル（`1`〜`22`） |
| `fileList` | `prefix` | ファイル一覧の保存方式。`"whole"`（単一ファイル）または `"paged"`（分割ファイル） |

`contains` と `inverted` では辞書（`dictionary`）と転置テーブル（`postings`）を個別に設定します。

```ts
inverted("title", { layout: { dictionary: { buckets: 4 }, postings: { zstdLevel: 9 } } })
```

## Pagefind による全文検索

`static-db-builder/engine/pagefind` の `pagefind()` は [Pagefind](https://pagefind.app/) を使った関連度順の全文検索インデックスを作成します。導入手順やブラウザからの利用方法は[全文検索](../guides/articles.md)を参照してください。

| 設定 | 説明 |
|---|---|
| `fields` | 検索対象の文字列列（`null` 不可）。必須 |
| `select` | `hit.row` に含める列 |
| `filterBy` | クエリ時に `where` で絞り込む列 |
| `language` | 対象言語（`"en"`、`"ja"`、または `static-db-builder/engine/pagefind/japanese` の `japanese()`） |
| `ranking` | Pagefind のランキング重み（`termFrequency`、`termSimilarity`、`pageLength`、`termSaturation`）。省略可 |

`static-db-builder/engine/pagefind/japanese` の `japanese(options)` はビルド時に日本語の表記ゆれを正規化します（`kuromojin` が必要）。

| オプション | 説明 | 既定値 |
|---|---|---|
| `aliases` | 記事中の語句から別名への対応表（例: `{ "Queria": ["クエリア"] }`） | なし |
| `readings` | 漢字の読みがなでもヒットさせる | `true` |

## query() の条件

基本の条件構文は[自由な条件で検索する](../guides/tables.md#自由な条件で検索する)を参照してください。追加の条件と仕様は以下のとおりです。

| 条件 | 書き方 |
|---|---|
| 大文字・小文字と全角・半角を区別して比較 | `{ contains: "Speaker", normalize: [] }` |
| 条件に一致または `null` | `{ gte: 100, orNull: true }` |
| リストに値が含まれる | `{ has: "音響" }` |
| リストにいずれかの値が含まれる | `{ hasSome: ["音響", "映像"] }` |
| リストにすべての値が含まれる | `{ hasEvery: ["音響", "映像"] }` |

- `null` の行は `null` 指定と `orNull: true` 以外の条件には一致しません（`{ not: "音響" }` でも除外されます）。
- `null` が「上限なし」「不明」を意味する列には `orNull: true` を使います（例: `{ max_age: { gte: 30, orNull: true } }`）。
- 複数列で並べ替える場合は `orderBy: [{ category: "asc" }, { price: "desc" }]` と指定します。`null` は昇順・降順とも末尾に並びます。`orderBy` を省略すると設定の `order` 順になります。
- `limit` を省略すると一致した全行を返します。
- リスト列で使える条件は `has`、`hasSome`、`hasEvery`、`null`、`{ not: null }` のみで、`orderBy` には使えません。
- 条件値に `undefined` を渡すとエラーになります。条件を付けない列は `where` から省略してください。

## sql() の動作

基本の使い方は[SQL で集計や結合をする](../guides/tables.md#sql-で集計や結合をする)を参照してください。

- 対応構文は [Squirreling の README](https://github.com/hyparam/squirreling) に記載されています。
- `${max}` のような埋め込みは SQL 文字列ではなくパラメータとしてバインドされるため、ユーザー入力を安全に渡せます。
- 結果に型を付ける場合は `db.sql<型>` のように型引数を指定します。
- 件数と整数の合計は `number` で返るため、$2^{53}$ を超える合計では精度が失われます。
- 並べ替え時、`null` は末尾になります。

## 複数の値をまとめて検索する

`exact()` インデックスで複数キーを調べる場合は `many()` を使うと、1 件ずつ呼ぶより読み取り回数を抑えられます。

```ts
const rows = await db.items.byId.many(["a1", "a2", "b7"])
```

- 結果は入力配列の順序では返りません。キー列の値で対応付けてください。
- 見つからないキーは結果に含まれず、同じキーを重複指定しても行は 1 度だけ返ります。
- `engine/parquet` と `engine/sstable` のどちらの `exact()` でも利用できます。

## キー順に並べた 1 つのファイルから検索する

`static-db-builder/engine/sstable` の `exact()` は全行を 1 つのソート済みファイルに格納し、クエリ時に必要なバイト範囲だけを読み取ります。行数が増えてもファイル数が増えないため、頻繁に更新する大きいテーブルの書き込みコストを抑えられます。

このエンジンは試験中で、[HTTP Range リクエスト対応のデプロイ先](hosts.md#上限)が必要です。

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/sstable"

indexes: { items: { byId: exact("id") } },
```

```ts
const rows = await db.items.byId("a1")
```

- キー列は `null` を含まない文字列または整数列である必要があります。
- 同一キーを持つ複数行の並び順は不定です。
- 初回クエリでブロックインデックスを読むため、2 回目以降より読み取りデータ量が多くなります。大規模テーブルではインデックスをページ分割するため初回リクエストが 1 回増えますが、読み取るのは必要なページだけです。再起動なしでデータが更新される常駐検索 API では、リクエストごとに共通の [`memory`](client.md#リクエストの間でバージョンを再利用する) `Map` を渡して `createClient` を呼んでください（単一の `db` インスタンスの再利用は、アプリ同梱の静的サイトや短命スクリプト向けです）。
- 同じ `db` に対するクエリ（同時実行を含む）では、最近アクセスしたブロックの読み取りと展開を 1 回で済ませます。
- Cloudflare Workers で [`nodejs_compat`](https://developers.cloudflare.com/workers/runtime-apis/nodejs/) を有効にすると、ランタイムの Zstandard デコーダーを使って展開時の CPU 時間を短縮できます。無効の場合やブラウザでは JavaScript 版のデコーダーを使います。
- `exact("id", { zstdLevel: 9 })` のように Zstandard 圧縮レベル（`1`〜`19`、既定値 `3`）を指定できます。
- 1 行が大きいテーブルでは [`limits.maxReadBytes`](config.md) を最大行サイズ以上に設定してください。
- `createClient` に独自の `files` を渡す場合は `range` も併せて渡します。
- ファイル形式はリリース間で変更される可能性があり、変更時は再ビルドが必要です。

## 近いベクトルを検索する

`static-db-builder/engine/vector` の `nearest()` は、入力した数値配列（ベクトル）に近い行を距離の近い順に返します。列には全行で同じ長さの数値配列を格納します。

このエンジンは試験中で、[HTTP Range リクエスト対応のデプロイ先](hosts.md#上限)が必要です。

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

テーブル内の既存行に似た行を探す場合は、`exact()` 等でその行を取得してからベクトルを渡します（先頭には距離 `0` の自身が入ります）。

| 設定 | 説明 | 既定値 |
|---|---|---|
| `metric` | 距離の測り方。`"cosine"`（向きのみ比較）または `"euclidean"`（直線距離） | `"cosine"` |

- 初回クエリで全ベクトルを読み取るため、行数や次元数が大きい場合は事前に読み取りデータ量を確認してください。
- 返却件数はクエリ時の `limit` で指定します（既定値: `10`）。
- ベクトルは 32 ビット浮動小数点数で保存されます。
- ベクトル欠損、次元数不一致、`null`・`NaN`・無限大を含む行があるとビルドが失敗します。`"cosine"` では全要素が 0 のベクトルでも失敗します。
- ファイル形式はリリース間で変更される可能性があり、変更時は再ビルドが必要です。

## SQL でテーブルを検索する

`static-db-builder/engine/sqlite` の `sqlite()` はテーブルを [SQLite](https://www.sqlite.org/) ファイルに変換し、クエリに必要なページだけを読み取ります。条件を自由に組み合わせる大きいテーブルの検索に適しています。

このエンジンは試験中で、[HTTP Range リクエスト対応のデプロイ先](hosts.md#上限)が必要です。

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

Node.js と Cloudflare Workers では、初回クエリ前に `useWasm()` へ SQLite の WASM バイナリを渡します。

```ts
// Node.js
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { useWasm } from "static-db-builder/engine/sqlite/client"

const file = createRequire(import.meta.url).resolve("@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm")
useWasm(await readFile(file))
```

```ts
// Cloudflare Workers（Wrangler が WASM モジュールとして解決）
import wasm from "@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"
import { useWasm } from "static-db-builder/engine/sqlite/client"

useWasm(wasm)
```

ブラウザでは通常 `useWasm()` の呼び出しは不要です。WASM ファイルが見つからないエラーが出る場合は、取得して `useWasm(await (await fetch(url)).arrayBuffer())` のように渡してください。

### 設定と SQL の注意点

| 設定 | 説明 |
|---|---|
| `indexes` | よく使う条件の列タプル一覧（例: `[["prefecture_code", "end_date"], ["subsidy_id"]]`）。省略可。最頻出パターンのインデックスを先頭に書くと行がその順に格納され、読み取りデータ量をさらに削減できる |

- ユーザー入力は必ず `?` プレースホルダーで渡してください。未検証の SQL を実行するとアプリが開いている他テーブルも読まれるおそれがあります。
- SQL のテーブル名には設定で定義した名前を使います。1 文で扱えるテーブルは 1 つ（結合不可）で、読み取り専用です。
- 既定では 1 クエリの読み取りデータ量が `4 MiB` を超えるとエラーになります。適切なインデックスを追加するか、第 3 引数 `{ maxReadBytes }` でクエリ単位の上限を変更してください。これはビルド時の Parquet/SSTable 分割に使う [`config.limits.maxReadBytes`](config.md)（既定値 `64 KiB`）とは別の上限です。
- 対応する列型は整数、文字列、浮動小数点数、真偽値（`0`/`1` で格納）です。それ以外の列はトップレベルの `select` で除外してください。
- 再起動なしでデータが更新される常駐検索 API では、リクエストごとに共通の [`memory`](client.md#リクエストの間でバージョンを再利用する) `Map` を渡して `createClient` を呼ぶと、ページキャッシュを共有して読み取り回数を抑えられます（単一の `db` インスタンスの再利用は、アプリ同梱の静的サイトや短命スクリプト向けです）。
- Cloudflare Workers では無料プランの CPU 時間上限（10 ms）では不足することがあるため、有料プランを利用してください。

## 配列の範囲を読む

`static-db-builder/engine/zarr` の `grid()` は多次元グリッド（標高、メッシュ人口、時空間データなど）から指定範囲の値を読み取ります。1 行が 1 セルに対応し、0 以上の整数座標列を `axes` に、値列を第 1 引数に指定します。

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
// shape: [100, 40]、data: 行優先で並ぶ 4,000 要素の Float32Array
```

緯度・経度からグリッド座標を作る場合は、[`views()`](../guides/sources.md#sql-でテーブルを作る) で座標列を生成し、アプリ側でも同じ式で範囲を計算します。

```ts
// sdb.config.ts（北緯 20 度・東経 122 度起点、0.01 度メッシュ）
source: views(parquet({ points: "points.parquet" }), {
  meshes: `select floor((latitude - 20) / 0.01)::integer as y, floor((longitude - 122) / 0.01)::integer as x,
      sum(population)::float as population
    from points group by all`,
}),
```

```ts
const cell = (lat: number, lon: number) =>
  [Math.floor((lat - 20) / 0.01), Math.floor((lon - 122) / 0.01)] as const
const [south, west] = cell(35.6, 139.7)
const [north, east] = cell(35.7, 139.8)
const { shape, data } = await db.meshes.population([south, north + 1], [west, east + 1])
```

| 設定 | 説明 | 既定値 |
|---|---|---|
| `axes` | 各軸の座標列 | 必須 |
| `chunks` | 1 ファイルあたりのセル数（軸ごと） | ビルド時に自動で決定 |
| `maxCells` | 1 クエリで読み取れる最大セル数。超過時は読み取り前にエラーになる | `4_194_304`（16 MiB） |

- 行のないセルと範囲外セルは `NaN` になります。値は 32 ビット浮動小数点数で保存されます。
- 重複座標、負の座標、`null` の値や座標があるとビルドが失敗します。
- `chunks` を省略すると、ビルド時に表の一部を圧縮して測り、1 ファイルが約 41 KB になる大きさを選びます。1 セルだけの取得にも、広い範囲の取得にも、余計な時間がかかりにくい大きさです。配信先のファイル数の上限に収まらない場合は、収まるまでチャンクを大きくします。1 地点の 1 年分の値を取得する場合の `[365, 16, 16]` のように、クエリの形がほぼ決まっている場合は `chunks` を指定してください。詳しくは[測定結果](https://github.com/udus122/static-db-builder/blob/main/benchmarks/zarr/README.md)を参照してください。
- `chunks` を指定してファイル数が配信先の上限を超える場合は、値を大きくしてください（空チャンクのファイルは生成されません）。
- データは `zarr/<テーブル>/<検索>/` 以下に [Zarr](https://zarr.dev/) v3 形式で保存され、ほかの Zarr ライブラリからも読み取れます。

## PMTiles のファイルからタイルを読む

`static-db-builder/engine/pmtiles` の `pmtiles()` は [PMTiles](https://docs.protomaps.com/pmtiles/) アーカイブからタイルを 1 枚ずつ読み取ります（地図、標高、道路網など）。[HTTP Range リクエスト対応のデプロイ先](hosts.md#上限)が必要です。

元データテーブルには PMTiles ファイルごとに 1 行を記述します（例: `name` 列にタイルセット名、`file` 列にパスまたは URL）。

```ts
// sdb.config.ts
import { pmtiles } from "static-db-builder/engine/pmtiles"

indexes: {
  tilesets: { tiles: pmtiles("name", { file: "file", from: "https://example.com/tiles/" }) },
},
```

返されたソースを [pmtiles](https://www.npmjs.com/package/pmtiles) ライブラリの `PMTiles` に渡してタイルを取得します。

```ts
import { PMTiles } from "pmtiles"

const roads = new PMTiles(db.tilesets.tiles("roads"))
const tile = await roads.getZxy(12, 3638, 1612)
```

| 設定 | 説明 |
|---|---|
| `file` | ファイルパスまたは URL の列。必須 |
| `from` | `file` の相対パスの起点となるフォルダまたは URL |
| `sha256` | 期待する SHA-256 ダイジェストの列。不一致時はビルドが失敗 |
| `metadata` | PMTiles メタデータの期待値（例: `{ spec: "my-tiles/1" }`）。ビルド時とクライアント起動時の両方で検証される |

- バージョンごとに全アーカイブのコピーを保持します。サイズが大きい場合は[古いバージョンを削除](../guides/deploy.md)してください。
- サーバーではリクエスト間で共通キャッシュ（`new PMTiles(source, cache)`）を渡すと読み取り回数を減らせます。
- `createClient` に独自の `files` を渡す場合は `range` も併せて渡します。
