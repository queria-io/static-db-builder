---
description: 複数テーブルの読み込み、DuckDB SQL ビューによるビルド時加工、フォルダ内ファイルの一括インデックス作成。
sidebar:
  label: データソースと SQL ビュー
  order: 9
---

# データソースと SQL ビュー

このガイドでは、複数テーブルの構成、ビルド時に DuckDB SQL でデータを加工する `views()`、フォルダ内のファイルを一括で検索可能にする `dataFolder()` プリセットの使い方を説明します。

## 複数のテーブルを使う

ファイルごとにテーブル名を割り当て、テーブル単位で検索インデックスを定義します。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { all, exact } from "static-db-builder/engine/parquet"

export default {
  source: csv({ items: "./items.csv", shops: "./shops.csv" }),
  indexes: {
    items: { byId: exact("id") },
    shops: { byId: exact("id"), all: all() },
  },
}
```

- フォルダ内の CSV と Parquet ファイルをまとめて読み込むには、`static-db-builder/source/folder` の `folder("./data")` を使います（`items.csv` は `items` テーブルになります）。
- [FDL](https://fdl.queria.io) で公開されたテーブルを使うには、`static-db-builder/source/fdl` の `fdl(url)` を使います。詳しくは[FDL のテーブルを読む](../reference/config.md#fdl-のテーブルを読む)を参照してください。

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
