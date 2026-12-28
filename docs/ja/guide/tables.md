---
description: ID、名前の先頭、名前の一部、値段の範囲などで、テーブルの行を検索する方法。
sidebar:
  order: 1
---

# 文字列検索、条件検索、SQL

商品、住所、会社の一覧のようなテーブルから、行を検索する方法を説明します。

## 検索の種類を選ぶ

| したいこと | 書き方 |
|---|---|
| ID やコードで 1 件を取得する | `exact("id")` |
| 入力の途中で候補を出す | `prefix("title")` |
| 名前の一部で検索する | `contains("title")` |
| 値段の範囲などの条件を組み合わせる、並べ替える | [`query()`](#自由な条件で検索する) |
| 件数や合計を求める、複数のテーブルを結合する | [`sql()`](#sql-で集計や結合をする) |

次の検索は、別のページで説明します。

- 表記が少し違う名前: [あいまい検索](similar.md)
- 緯度と経度: [地理空間検索](places.md)
- 記事などの長い文章: [全文検索](articles.md)
- 埋め込みなどのベクトル: [ベクトル検索](vector.md)
- 大きいテーブルを自由な条件で検索: [SQLite での SQL 検索](sqlite.md)
- そのほか: [エンジンの比較](engines.md)

検索は、`sdb.config.ts` の `indexes` にテーブルごとに書きます。1 つのテーブルに、いくつでも書けます。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact, prefix } from "static-db-builder/engine/parquet"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      suggest: prefix("title"),
      search: contains("title", { filterBy: "category" }),
    },
  },
}
```

```ts
await db.items.byId("001")
await db.items.suggest("防水")
await db.items.search("スピーカー", { where: { category: "音響" } })
```

`prefix` と `contains` は、大文字と小文字、全角と半角を区別しません。`exact` は、データとまったく同じ値だけを見つけます。

検索を増やすと、その分だけファイルが増えます。使わない検索は消してください。それぞれの検索で使える設定は、[検索関数](../reference/search.md)にあります。

## オートコンプリート

入力の途中で題名の候補を出すには、文字が変わるたびに `prefix()` で検索します。候補の表示には、HTML の `<datalist>` を使えます。

```html
<input type="search" list="titles" aria-label="題名" />
<datalist id="titles"></datalist>
```

```ts
import { db } from "./db.ts"

const input = document.querySelector<HTMLInputElement>("input[list=titles]")
const titles = document.querySelector("#titles")

input?.addEventListener("input", async () => {
  const text = input.value
  const items = text ? await db.items.suggest(text) : []
  // 検索している間に入力が変わったら、結果を捨てる
  if (input.value !== text) return
  const options = [...new Set(items.map(({ title }) => title))].slice(0, 8).map((title) => new Option(title))
  titles?.replaceChildren(...options)
})
```

`db.ts` は、`createClient(search)` が返すクライアントを export するファイルです。

## 絞り込む

絞り込みに使う列を 1 つ `filterBy` に書くと、検索するときに `where` で値を指定できます。使えるのは文字列の列です。複数の値を渡すと、どれかに一致する行を返します。

```ts
await db.items.search("スピーカー", { where: { category: "音響" } })
await db.items.search("スピーカー", { where: { category: ["音響", "小物"] } })
```

`where` を付けずに `limit` だけを付けると、結果が 1 つの分類に偏ることがあります。件数の多い検索語では、分類ごとにまとめて行を返すためです。偏らないようにするには、`limit` を付けずに検索し、並べ替えてから先頭を取り出します。

```ts
const rows = await db.items.search("スピーカー")
const first = rows.sort((a, b) => a.price - b.price).slice(0, 20)
```

この書き方でも、読むファイルの量は `limit` を付けたときと同じです。

画面に分類の一覧を出すときは、分類だけのテーブルを [`views()`](#sql-でテーブルを作る) で作り、`all()` ですべての行を読みます。

```ts
source: views(csv({ items: "./items.csv" }), {
  categories: "select distinct category from items",
}),
indexes: {
  items: { search: contains("title", { filterBy: "category" }) },
  categories: { all: all() },
},
```

## 自由な条件で検索する

値段の範囲や並び順を、検索するたびに変えたいときは `query()` を使います。

```ts
// sdb.config.ts
import { query } from "static-db-builder/engine/parquet"

indexes: { items: { query: query() } }
```

```ts
await db.items.query({
  where: { category: "音響", price: { lt: 5000 } },
  orderBy: { price: "asc" },
  limit: 20,
  select: ["id", "title", "price"],
})
```

`query()` は、最初の 1 回でテーブル全体を読みます。2 回目からは、読んだデータを使います。小さいテーブルに向いています。大きいテーブルでは、`exact` や `contains` を使うと読む量が少なくなります。

`where` には、次の条件を書けます。

| 条件 | 書き方 |
|---|---|
| 同じ値 | `category: "音響"` |
| 違う値 | `category: { not: "音響" }` |
| どれかの値 | `category: { in: ["音響", "小物"] }` |
| 以上、未満など | `price: { gte: 100, lt: 500 }`（`gt` は「より大きい」、`lte` は「以下」） |
| 文字列を含む | `title: { contains: "防水" }` |
| 文字列で始まる | `title: { startsWith: "防水" }` |
| 空欄 | `note: null` |
| 空欄以外 | `note: { not: null }` |
| どれかの条件に合う | `OR: [{ category: "音響" }, { price: { lt: 500 } }]` |

条件を複数書くと、すべてに合う行を返します。

2 ページ目以降を表示するときは、`offset` で飛ばす件数を指定します。1 ページに 20 件なら、3 ページ目は `{ limit: 20, offset: 40 }` です。

複数の列での並べ替え、値のリストを持つ列、空欄の扱いは、[`query()` の条件](../reference/search.md#query-の条件)にあります。

### 利用者の入力を渡すとき

フォームや URL から受け取った値は、`String(value)` や `Number(value)` で変換してから渡してください。変換しないと、利用者が `{ not: null }` のようなオブジェクトを送り、条件を書き換えることができます。

`where` や `select` は、データを隠すためには使えません。公開したファイルには、検索結果に出ない行や列も入っています。見せてはいけない列は、設定の [`select`](../reference/config.md) で除いてください。

## SQL で集計や結合をする

分類ごとの件数のような集計や、テーブルの結合には `sql()` を使います。SQL を実行するパッケージ [Squirreling](https://github.com/hyparam/squirreling) もインストールします。

```sh
npm install --save-exact squirreling@0.17.17
```

`sql()` は `queries` に書きます。SQL で使うテーブルには、`query()` か `all()` を付けておきます。

```ts
// sdb.config.ts
import { query, sql } from "static-db-builder/engine/parquet"

indexes: { items: { query: query() } },
queries: { sql: sql() },
```

```ts
const max = 5000
const rows = await db.sql<{ category: string; n: number }>`
  select category, count(*) as n from items where price < ${max} group by category
`
```

- 変数は `${max}` のように埋め込みます。複数の値は `category in (${["音響", "小物"]})` と書きます。列名やテーブル名は埋め込めません。
- SQL で使うテーブルは、最初の 1 回で全体を読みます。
- アプリのコードは、圧縮後で約 56 KB 増えます。絞り込みと並べ替えだけなら、`query()` を使ってください。

使える構文と、値の型の注意は、[`sql()` の動作](../reference/search.md#sql-の動作)にあります。

## 複数のテーブルを使う

ファイルごとにテーブルの名前を付け、テーブルごとに検索を書きます。

```ts
source: csv({ items: "./items.csv", shops: "./shops.csv" }),
indexes: {
  items: { byId: exact("id") },
  shops: { byId: exact("id"), all: all() },
}
```

- フォルダの CSV と Parquet をまとめて読むときは、`static-db-builder/source/folder` の `folder("./data")` を使います。`items.csv` は、テーブル `items` になります。
- [FDL](https://fdl.queria.io) で公開したテーブルを使うときは、`static-db-builder/source/fdl` の `fdl(url)` を使います。書き方は[設定](../reference/config.md#fdl-のテーブルを読む)にあります。

## SQL でテーブルを作る

元のデータを、検索しやすい形に変えてからビルドできます。`views()` に、DuckDB の SQL を書きます。次のようなときに使います。

- 2 つの列の組み合わせで検索する。
- 2 つのテーブルを先に結合しておく。
- 一部の行だけを使う。
- 構造体のように SDB が扱えない列を、文字列に変える。

次の例は、商品と地域の組み合わせで値段を検索できるようにします。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"
import { all, exact } from "static-db-builder/engine/parquet"

export default {
  source: views(csv({ prices: "./prices.csv", items: "./items.csv" }), {
    item_prices: `
      select item || '/' || area as key, title, price::integer as price
      from prices join items on items.id = prices.item`,
  }),
  indexes: { item_prices: { byKey: exact("key") }, items: { all: all() } },
}
```

```ts
await db.item_prices.byKey("001/east")
```

- 1 つのテーブルを、1 つの `SELECT` で作ります。
- CSV の列は、SQL の中では文字列です。数値として使う列は、`price::integer` のように変換します。
- 元のテーブルと同じ名前を付けると、元のテーブルの代わりに使われます。

SQL を実行するのは、ビルドのときだけです。

## フォルダに置いたファイルをすべて検索する

テーブルごとに検索を書かずに、`data` フォルダに置いた CSV と Parquet をすべて検索できるようにする方法です。`dataFolder()` を `plugins` に入れます。次の例は、インデックスを Amazon S3 に置きます。

```ts
// sdb.config.ts
import { defineConfig } from "static-db-builder/config"
import { s3 } from "static-db-builder/host/s3"
import { dataFolder } from "static-db-builder/preset/data-folder"

export default defineConfig({
  plugins: [dataFolder()],
  host: s3({ region: "ap-northeast-1", bucket: "my-data" }),
})
```

`npx sdb deploy` を実行すると、`data/items.csv` を `db.items.query({ where: { category: "音響" } })` のように検索できます。バケットの準備は、[デプロイとロールバック](deploy.md)にあります。

- すべてのテーブルに `query()` が付きます。`query()` はテーブル全体を読むので、10 MiB を超えるファイルがあるとビルドが止まります。
- 大きいファイルには、`indexes` に別の検索を書きます。次の例では、`items` に `byId` だけが付き、ほかのテーブルには `query()` が付きます。

```ts
export default defineConfig({
  plugins: [dataFolder()],
  indexes: { items: { byId: exact("id") } },
})
```

- すべての行と列が公開されます。公開しない列があるときは、`select` に公開する列を書いてください。
- フォルダを変えるときは、`dataFolder("./tables")` のように書きます。
- `source` を自分で書くと、`data` フォルダは読みません。その場合は `indexes` も書きます。

同じようなプラグインを自分で作る方法は、[プラグイン開発](../reference/plugins.md#設定を決めるプラグイン)にあります。
