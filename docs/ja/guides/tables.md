---
description: ID・前方一致・部分一致・条件フィルタ・SQL でテーブルの行を検索する方法。
sidebar:
  order: 2
---

# 文字列検索、条件検索、SQL

商品・住所・企業一覧のようなテーブルデータに対して、Parquet エンジンで検索インデックスを構築し、クエリを実行する方法を説明します。

## 検索関数を選ぶ

| 用途 | 検索関数 |
|---|---|
| ID やコードで完全一致検索する | `exact("id")` |
| 入力途中で候補を提示する（オートコンプリート） | `prefix("title")` |
| 文字列の一部で検索する（2 文字以上） | `contains("title")` |
| 価格帯などの条件を組み合わせて絞り込み・並べ替えする | [`query()`](#自由な条件で検索する) |
| 件数・合計の集計や複数テーブルの結合を行う | [`sql()`](#sql-で集計や結合をする) |

その他の検索用途については各ガイドを参照してください。

- 表記ゆれやタイポを含む検索: [あいまい検索](similar.md)
- 緯度・経度やポリゴンを使った検索: [地理空間検索](places.md)
- 記事などの長文テキスト: [全文検索](articles.md)
- 埋め込みなどのベクトル: [ベクトル検索](vector.md)
- 大規模テーブルへの自由な SQL クエリ: [SQLite での SQL 検索](sqlite.md)
- エンジン全体の違い: [エンジンの比較](engines.md)

各テーブルの検索インデックスは `sdb.config.ts` の `indexes` に定義します。1 つのテーブルに複数の検索インデックスを持たせられます。設定オブジェクトを `defineConfig()` で囲むのは任意ですが、型チェックに役立ちます。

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

`prefix()` と `contains()` は大文字・小文字および全角・半角を区別しません。`contains()` のクエリには 2 文字以上が必要です。`exact()` は元データと完全に一致する値だけを返します。

検索インデックスを増やすほど生成されるファイル数も増えるため、不要なインデックスは削除してください。各検索関数のオプション一覧は[検索関数](../reference/search.md)を参照してください。

## オートコンプリート

入力中に商品名の候補を表示するには、文字が変わるたびに `prefix()` インデックスへクエリを送り、HTML の `<datalist>` に候補を反映します。以下は `createClient(search)` の返り値を export する `./db.ts` を使う例です。

```html
<input type="search" list="titles" aria-label="商品名" />
<datalist id="titles"></datalist>
```

```ts
import { db } from "./db.ts"

const input = document.querySelector<HTMLInputElement>("input[list=titles]")
const titles = document.querySelector("#titles")

input?.addEventListener("input", async () => {
  const text = input.value
  const items = text ? await db.items.suggest(text) : []
  // クエリ実行中に入力が変わった場合は古い結果を破棄する
  if (input.value !== text) return
  const options = [...new Set(items.map(({ title }) => title))].slice(0, 8).map((title) => new Option(title))
  titles?.replaceChildren(...options)
})
```

## 絞り込む

検索インデックスのオプション `filterBy` に文字列型の列を 1 つ指定すると、クエリ時に `where` で値を絞り込めます。配列を渡すと、いずれかに一致する行を返します。

```ts
await db.items.search("スピーカー", { where: { category: "音響" } })
await db.items.search("スピーカー", { where: { category: ["音響", "小物"] } })
```

`filterBy` を設定したインデックスでは、`where` を指定せず `limit` のみを渡すと結果が特定のカテゴリに偏ることがあります（出現頻度の高い語ではカテゴリごとにまとめてデータが格納されるため）。全カテゴリから偏りなく上位を取得するには、`limit` を付けずに取得してアプリ側で並べ替えてから先頭を切り出してください。

```ts
const rows = await db.items.search("スピーカー")
const first = rows.sort((a, b) => a.price - b.price).slice(0, 20)
```

絞り込み用のカテゴリ一覧を UI に表示したい場合は、[`views()`](#sql-でテーブルを作る) で重複を除いたテーブルを作り、`all()` で全行を読み込みます。

```ts
source: views(csv({ items: "./items.csv" }), {
  categories: "select distinct category from items",
}),
indexes: {
  items: { search: contains("title", { filterBy: "category" }) },
  categories: { all: all() },
},
```

## 部分一致の結果をページごとに表示する

検索結果の先頭だけを見ることが多い場合は、上の例の `search` に `postingRows` を指定して `npx sdb build` を実行します。次の設定では、候補を ID 順に最大 128 行ずつに分けます。

```ts
search: contains("title", { postingRows: 128, order: ["id"], filterBy: "category" })
```

1 ページの表示件数は検索時に指定します。最初に `page.rows` を表示し、`page.hasMore` が `true` のときだけ「次へ」ボタンを表示します。

```ts
const options = { limit: 20, where: { category: "音響" } }
let page = await db.items.search.page("スピーカー", options)

async function loadNext() {
  if (!page.hasMore) return
  page = await db.items.search.page("スピーカー", { ...options, cursor: page.nextCursor })
}
```

次のページを取得するたびに、その直前のページの `nextCursor` を渡します。検索語や絞り込み条件を変えたら、カーソルを省略して先頭から検索します。総件数は最終ページで確定します。読み取りデータ量については[部分一致検索のページネーション](../reference/search.md#部分一致検索のページネーション)を参照してください。

## 自由な条件で検索する

価格帯や並び順をクエリごとに動的に変えたい場合は `query()` を使います。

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

`query()` は初回クエリでテーブル全体をダウンロードし、2 回目以降はそのデータを再利用します。小規模テーブルに適しており、大規模テーブルでは読み取りデータ量を抑えられる `exact()` や `contains()`（または [`sqlite()`](sqlite.md)）を選んでください。

`where` で使える演算子は次のとおりです。

| 条件 | 書き方 |
|---|---|
| 等しい | `category: "音響"` |
| 等しくない | `category: { not: "音響" }` |
| リストのいずれかに一致 | `category: { in: ["音響", "小物"] }` |
| 範囲比較 | `price: { gte: 100, lt: 500 }`（`gt` はより大きい、`lte` は以下） |
| 部分一致 | `title: { contains: "防水" }` |
| 前方一致 | `title: { startsWith: "防水" }` |
| `null` | `note: null` |
| `null` 以外 | `note: { not: null }` |
| いずれかの条件に一致（OR） | `OR: [{ category: "音響" }, { price: { lt: 500 } }]` |

複数の条件を並べると、すべてに一致する行（AND 条件）を返します。

2 ページ目以降を取得するには、`offset` でスキップする件数を指定します。1 ページ 20 件の場合、3 ページ目は `{ limit: 20, offset: 40 }` です。

複数列でのソート、配列型の列、`null` の扱いについては[`query()` の条件](../reference/search.md#query-の条件)を参照してください。

### ユーザー入力と非公開列の扱い

API の JSON リクエストボディやネストされたクエリ文字列パーサーから受け取った値を `where` に渡す場合は、事前に `String(value)` や `Number(value)` でプリミティブ値へ変換してください。パースされたオブジェクトをそのまま渡すと、呼び出し元が `{ not: null }` のような演算子オブジェクトを送り込んで検索条件を書き換えられる恐れがあります。

また、公開した静的インデックスファイルは誰でもダウンロードできるため、クエリ時の `where` や `select` でデータを秘匿することはできません。非公開の列を含めないようにするには、`sdb.config.ts` のトップレベル [`select`](../reference/config.md) に公開する列だけを列挙してください。

## SQL で集計や結合をする

カテゴリごとの件数集計や複数テーブルの結合には `sql()` を使います。SQL 実行エンジンの [Squirreling](https://github.com/hyparam/squirreling) をバージョン固定でインストールしてください。

```sh
npm install --save-exact squirreling@0.17.17
```

`sql()` は設定の `queries` に登録します。SQL から参照するテーブルには、あらかじめ `query()` または `all()` のインデックスを定義しておく必要があります。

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

- 値は `${max}` のように埋め込みます。配列を渡す場合は `category in (${["音響", "小物"]})` と記述します。列名やテーブル名は埋め込めません。
- 初回クエリで、参照する各テーブルの全体を読み込みます。
- `sql()` を使うと Squirreling がアプリのバンドルに含まれます。絞り込みと並べ替えだけで足りる場合は `query()` を使ってください。

対応する SQL 構文や返り値の型については[`sql()` の動作](../reference/search.md#sql-の動作)を参照してください。

## 複数のテーブルを使う

ファイルごとにテーブル名を割り当て、テーブル単位で検索インデックスを定義します。

```ts
source: csv({ items: "./items.csv", shops: "./shops.csv" }),
indexes: {
  items: { byId: exact("id") },
  shops: { byId: exact("id"), all: all() },
}
```

- フォルダ内の CSV と Parquet ファイルをまとめて読み込むには、`static-db-builder/source/folder` の `folder("./data")` を使います（`items.csv` は `items` テーブルになります）。
- [FDL](https://fdl.queria.io) で公開されたテーブルを使うには、`static-db-builder/source/fdl` の `fdl(url)` を使います。詳しくは[設定](../reference/config.md#fdl-のテーブルを読む)を参照してください。

## SQL でテーブルを作る

`views()` に DuckDB の SQL を書くと、ビルド前に元データを検索しやすい形へ加工できます。主に次のような用途に使います。

- 複数の列を組み合わせた複合キーを作成する
- 複数のテーブルを事前に結合しておく
- 不要な行を除外する
- 構造体など SDB 未対応の列を文字列へ変換する

次の例では、`prices` と `items` を事前に結合し、商品 ID と地域の組み合わせで価格を引けるようにします。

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

- 各ビューは 1 つの `SELECT` 文で定義します。
- CSV の列は SQL 内では文字列として扱われるため、数値として使う列は `price::integer` のように明示的にキャストしてください。
- 元のテーブルと同じ名前を付けると、そのテーブルを置き換えます。
- ビューの SQL が実行されるのはビルド時のみで、アプリ実行時には動きません。

## フォルダに置いたファイルをすべて検索する

テーブルごとに検索インデックスを定義せず、`data` フォルダ内の CSV と Parquet をまとめて検索可能にするには、`plugins` に `dataFolder()` プリセットを追加します。以下は Amazon S3 にデプロイする例です。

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

`npx sdb deploy` のあと、`data/items.csv` に対して `db.items.query({ where: { category: "音響" } })` のようにクエリを実行できます。バケットの準備手順は[デプロイとロールバック](deploy.md)を参照してください。

- すべてのテーブルに自動で `query()` インデックスが付きます。`query()` はテーブル全体を読み込むため、10 MiB を超えるファイルがあるとビルドエラーになります。
- 大規模なファイルには `indexes` で個別に検索インデックスを指定してください。次の例では `items` に `byId` のみを設定し、他のテーブルは `query()` のままにします。

```ts
export default defineConfig({
  plugins: [dataFolder()],
  indexes: { items: { byId: exact("id") } },
})
```

- `select` を省略するとすべての行と列が公開されます。非公開にしたい列がある場合は、トップレベルの `select` に公開する列だけを列挙してください。
- 対象のフォルダを変更するには `dataFolder("./tables")` のようにパスを渡します。
- `source` を自分で指定した場合、`data` フォルダは読み込まれません。`indexes` も合わせて記述してください。

同様の設定プラグインを自作する方法は[プラグイン開発](../reference/plugins.md#設定を決めるプラグイン)を参照してください。
