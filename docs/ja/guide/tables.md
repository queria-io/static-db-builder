---
description: ID、名前の先頭、名前の一部、自由な条件で表の行を探す。
sidebar:
  order: 2
---

# 表を検索する

商品、住所、法人のような表から行を探す方法です。検索は `sdb.config.ts` の `indexes` に、表の名前ごとに書きます。

## 探し方を選ぶ

| したいこと | 書き方 |
|---|---|
| ID やコードで 1 件を引く | `exact("id")` |
| 入力の途中で候補を出す | `prefix("title")` |
| 名前の一部で探す | `contains("title")` |
| 条件を組み合わせ、並べ替えて探す | `query()` |
| 集計や表の結合をする | `sql()` |
| 表記が少し違う名前を探す | `inverted("title")`。[似た文字列を探す](similar.md)を参照 |
| 地点を含む区域を探す | `covers("geometry")`。[位置で探す](places.md)を参照 |
| 記事を関連の強い順に探す | `pagefind({ … })`。[記事を検索する](articles.md)を参照 |

1 つの表に検索をいくつでも付けられます。検索ごとに専用のファイルを作るので、検索を足すと索引の容量が増えます。各関数の設定は[検索の関数](../reference/search.md)にあります。ベクトル、配列、タイル、大きい表への SQL は[エンジンを選ぶ](engines.md)を参照してください。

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

検索では大文字と小文字を区別します。`contains` で区別しないようにするには、[`normalize`](../reference/search.md#共通の設定) を設定します。`exact` と `prefix` にはこの設定がないので、元データに小文字にした列を足し、小文字にした入力で検索します。

## 絞り込む

`filterBy` に指定した列の値は、検索するときに `where` で渡せます。`where: { category: ["音響", "小物"] }` のように複数の値を渡すと、どれかに一致する行を返します。件数の多い語は `filterBy` の値ごとにファイルを分けるので、`where` を付けると読取量が減ります。

## 自由な条件で検索する

`query()` を付けた表は、絞り込み、並べ替え、件数、返す列を呼び出すときに指定できます。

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

初回に表の全行を読み、2 回目からは読み込んだ行を使います。行が多い表を `id` などの決まった列で引く場合は、`exact` などを使うと読取量が減ります。

| 条件 | 書き方 |
|---|---|
| 一致、空欄 | `category: "音響"`、`note: null` |
| 不一致、空欄以外 | `{ not: "音響" }`、`{ not: null }` |
| いずれかに一致 | `{ in: ["音響", "小物"] }` |
| 大小 | `{ gte: 100, lt: 500 }`（`lt`、`lte`、`gt`、`gte`） |
| 文字列 | `{ contains: "防水" }`、`{ startsWith: "防水" }`。大文字と小文字、全角と半角を区別する |
| 文字列（変換してから比べる） | `{ contains: "ｽﾋﾟｰｶｰ", normalize: ["nfkc", "lowercase"] }` |
| リストに値を含む | `{ has: "音響" }`、`{ hasSome: ["音響", "映像"] }`（どれか）、`{ hasEvery: ["音響", "映像"] }`（すべて） |
| 条件に合うか、空欄 | `{ gte: 100, orNull: true }` |
| どれかの条件に合う | `OR: [{ category: "音響" }, { price: { lt: 500 } }]` |

- 並べた条件は、すべてに合う行を返します。空欄の行は、`null` と `{ not: null }` 以外の条件には合いません。
- `orderBy` は、昇順でも降順でも空欄を最後に並べます。複数の列で並べる場合は `[{ category: "asc" }, { price: "desc" }]` と書きます。`orderBy` がない場合は、設定の `order` の順に返します。
- `offset` を指定すると、その件数を飛ばしてから `limit` の件数を返します。3 ページ目なら `{ limit: 20, offset: 40 }` です。`limit` がなければ、一致した行をすべて返します。
- 値が `undefined` の条件はエラーになります。条件を付けない場合は、その列を `where` に書かないでください。
- 値のリストを持つ列に使える条件は、`has`、`hasSome`、`hasEvery`、`null`、`{ not: null }` です。並べ替えには使えません。
- `orNull: true` を付けると、その列が空欄の行も返します。空欄が「制限なし」や「不明」を表す列に使います。たとえば `{ max_age: { gte: 30, orNull: true } }` は、上限の年齢がない行も返します。
- フォームやリクエストの値を渡すときは、`String(value)` などで型をそろえてください。`{ not: null }` のようなオブジェクトを受け取ると、別の条件として扱います。
- 索引のファイルを配信していれば、`where` で外した行も `select` で外した列も読めます。見せてはいけないデータは、設定の `select` か元データで除いてください。

## SQL で集計や結合をする

設定の `queries` に `sql()` を書くと、`query()` か `all()` を付けた表を SQL で検索できます。SQL の実行には [Squirreling](https://github.com/hyparam/squirreling) を使うので、一緒にインストールします。

```sh
npm install --save-exact squirreling@0.17.17
```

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

- `${max}` のように埋め込んだ値は、SQL の文字列にはつながず、値として渡します。複数の値は `category in (${["音響", "小物"]})` と書きます。列名や表名は埋め込めません。
- 使う表の全行を読んでから実行します。アプリのコードは gzip で約 56 KB 増えます。条件が決まっている検索には `query()` を使ってください。
- 結果の型は SQL から決まらないので、必要な場合は `db.sql<型>` と書きます。
- 使える構文は Squirreling の README にあります。空欄は `query()` と同じく最後に並べます。件数や整数の合計は `number` で返し、2 の 53 乗を超える合計は誤差が出ます。
- 絵文字などの U+FFFF を超える文字と、全角英数字など U+E000 から U+FFFF の文字が混ざる列では、文字列の順序が `query()` や DuckDB と異なります。

## 複数の表

表ごとに検索を書きます。検索の名前は、表が違えば同じでも構いません。

```ts
source: csv({ items: "./items.csv", shops: "./shops.csv" }),
indexes: {
  items: { byId: exact("id") },
  shops: { byId: exact("id"), all: all() },
}
```

フォルダの CSV と Parquet をまとめて読む場合は、`static-db-builder/source/folder` の `folder("./data")` を使います。`items.csv` が表 `items` になります。

FDL の表を使う場合は、`source` を `static-db-builder/source/fdl` の `fdl(url)` にします。表が `main` 以外のスキーマにある場合は `schema` も指定します。`indexes` の名前は、カタログの表の名前にします。

## SQL で表を作る

検索したい形の表が元データにない場合は、データソースを `views()` で囲み、DuckDB の SQL で表を書きます。SQL を実行するのはビルドのときだけです。2 つの列の組で引く、表を先に結合しておく、一部の行だけを残す、構造体のように SDB が扱えない列を文字列にする、といった場合に使います。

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

- 1 つの表を 1 つの `SELECT` で書きます。データソースのどの表も読めます。表の名前だけを書き、カタログの場合は `schema` に指定したスキーマの表を読みます。
- 読む表と同じ名前を付けられます。その場合、`indexes` ではその表の代わりになります。
- ここに書かない表も、そのまま `indexes` で使えます。
- CSV の列は SQL の中では文字列なので、`price::integer` のように変換します。

## フォルダに置いたファイルをすべて検索する

`data` フォルダに CSV か Parquet を置き、`dataFolder()` を `plugins` に入れると、すべてのファイルを検索できる索引を作れます。`host` には、索引を置く場所を書きます。次は Amazon S3 の例です。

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

`npx sdb deploy` を実行すると、`data/items.csv` を `db.items.query({ where: { category: "音響" } })` のように検索できます。バケットの準備と、Google Cloud Storage、Azure Blob Storage、Cloudflare R2 に置く書き方は、[デプロイして切り替える](deploy.md)を参照してください。

`dataFolder()` は、書いていない設定に次の値を入れます。

| 設定 | 値 |
|---|---|
| `source` | `folder("data")`。`data` フォルダの直下にあるすべての CSV と Parquet。ファイル名を表の名前にする |
| `indexes` | すべての表に [`query()`](#自由な条件で検索する) を付ける |

- フォルダは `dataFolder("./tables")` のように変えられます。
- フォルダの表は、すべての行と列をアップロードします。公開しない列があるときは、`select` で公開する列を指定してください。
- `query()` は初回に表の全行を読みます。そのため、10 MiB を超えるファイルがあるとビルドを止めます。`indexes` にその表の検索を書くと、ビルドできます。
- 自分で書いた設定が優先されます。`indexes` は表ごとに置き換えます。次の設定では、`items` は `byId` だけになり、ほかの表には `query()` が付きます。

```ts
export default defineConfig({
  plugins: [dataFolder()],
  indexes: { items: { byId: exact("id") } },
})
```

- `source` を書いた場合は、`data` フォルダを読みません。`indexes` も書いてください。

`plugins` に入れるプラグインは自分でも作れます。[プラグインを作る](../reference/plugins.md#設定を決めるプラグイン)を参照してください。
