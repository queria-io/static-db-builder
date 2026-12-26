# <img src="https://raw.githubusercontent.com/queria-io/static-db-builder/main/docs/sdb.svg" alt="" width="36" height="36"> SDB（Static Database Builder）

[English](README.md) | 日本語

CSV、Parquet、[FDL](https://www.npmjs.com/package/@queria-io/fdl) のテーブルから検索用のインデックスを作り、アプリで検索するためのコードを生成するライブラリです。インデックスは静的なファイルなので、データベースのサーバーを動かさずに、静的サイトやクラウドのストレージに置いて使えます。

```sh
npm install static-db-builder
```

ビルドに使う DuckDB も一緒に入ります。`static-db-builder/client` は DuckDB を読み込まないので、アプリのバンドルには含まれません。

## 使い方

`sdb.config.ts` に、元データの場所と、どの列をどう検索するかを書きます。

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

`npx sdb build` を実行すると、次のものができます。

- `public/sdb/`: 検索用のインデックス。サイトと一緒に配信します。Git には入れません
- `src/sdb.generated.ts`: 列の型と検索の一覧。アプリから読み込みます。Git に入れます
- `.sdb/`: ビルドが読む元データのコピー。すべての列を含みます。Git に入れず、公開もしません

```ts
import { createClient } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search)

await db.items.byId("001")
await db.items.suggest("防水")
await db.items.search("スピーカー", { where: { category: "音響" } })
type Item = Rows["items"]
```

## ドキュメント

- [概要](docs/ja/index.md)と、検索ページを作るチュートリアルの[はじめに](docs/ja/getting-started.md)
- ガイド: [エンジンを選ぶ](docs/ja/guide/engines.md)、[テーブルを検索する](docs/ja/guide/tables.md)、[似た文字列を検索する](docs/ja/guide/similar.md)、[位置で検索する](docs/ja/guide/places.md)、[記事を検索する](docs/ja/guide/articles.md)、[検索結果を確認する](docs/ja/guide/check.md)、[検索の設定を比較して選ぶ](docs/ja/guide/benchmark.md)、[使い方に合う設定を探す](docs/ja/guide/optimize.md)、[デプロイして切り替える](docs/ja/guide/deploy.md)
- リファレンス: [設定](docs/ja/reference/config.md)、[検索の関数](docs/ja/reference/search.md)、[アプリから読む](docs/ja/reference/client.md)、[CLI](docs/ja/reference/cli.md)、[デプロイ先](docs/ja/reference/hosts.md)、[プラグインを作る](docs/ja/reference/plugins.md)、[スクリプトからビルドと検査をする](docs/ja/reference/scripts.md)、[import できるパス](docs/ja/reference/entries.md)、[仕組みと低水準の API](docs/ja/reference/internals.md)
- [設計](docs/ja/design.md)

[3 つのサービスの例](examples/README.ja.md)もあります。
