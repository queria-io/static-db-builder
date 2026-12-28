# <img src="https://raw.githubusercontent.com/udus122/static-db-builder/main/docs/sdb.svg" alt="" width="36" height="36"> SDB（Static Database Builder）

[English](README.md) | 日本語

SDB は、CSV などのデータを、Web サイトやアプリから検索できるようにするライブラリです。データベースのサーバーは使いません。

データから検索用のファイルを作り、サイトと一緒に置きます。アプリは検索のたびに、必要なファイルだけを読みます。[16 万件の作品を検索するデモ](https://sdb.staticdatabase.org/ja/live-demo/)で試せます。

```sh
npm install static-db-builder
```

Node.js 22.18 以降が必要です。

## 使い方

設定ファイル `sdb.config.ts` に、データの場所と、作りたい検索を書きます。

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

- `public/sdb/`: 検索用のファイル（インデックス）です。サイトと一緒に公開します。Git には入れません。
- `src/sdb.generated.ts`: アプリから検索を呼び出すためのコードです。Git に入れます。
- `.sdb/`: ビルドのときに使う、元データのコピーです。Git に入れず、公開もしません。

アプリでは、設定に書いた名前で検索を呼び出します。

```ts
import { createClient } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search)

await db.items.byId("001")
await db.items.suggest("防水")
await db.items.search("スピーカー", { where: { category: "音響" } })
type Item = Rows["items"] // 1 行の型
```

データに含まれるすべての列が公開されます。公開する列を選ぶ方法は、[はじめに](https://sdb.staticdatabase.org/ja/getting-started/)にあります。同じページで、空のフォルダから検索ページを作って公開する手順も説明しています。

## AI エージェントで使う

Claude Code、Codex、Cursor などのエージェントに SDB の使い方を教えるスキルがあります。プロジェクトのフォルダで次のコマンドを実行します。

```sh
npx skills add udus122/static-db-builder
```

英語のドキュメントは、npm のパッケージの `node_modules/static-db-builder/docs/` にも入っています。

## ドキュメント

- [概要](docs/ja/index.md)と、検索ページを作るチュートリアルの[はじめに](docs/ja/getting-started.md)。続きは[検索の種類を増やす](docs/ja/more-searches.md)
- ガイド: [エンジンを選ぶ](docs/ja/guide/engines.md)、[テーブルを検索する](docs/ja/guide/tables.md)、[似た文字列を検索する](docs/ja/guide/similar.md)、[位置で検索する](docs/ja/guide/places.md)、[記事を検索する](docs/ja/guide/articles.md)、[グラフをたどる](docs/ja/guide/graph.md)、[アプリから検索する](docs/ja/guide/apps.md)、[検索結果を確認する](docs/ja/guide/check.md)、[検索の設定を比較して選ぶ](docs/ja/guide/benchmark.md)、[使い方に合う設定を探す](docs/ja/guide/optimize.md)、[デプロイして切り替える](docs/ja/guide/deploy.md)、[データを定期的に更新する](docs/ja/guide/schedule.md)
- [困ったとき](docs/ja/troubleshooting.md)
- リファレンス: [設定](docs/ja/reference/config.md)、[検索の関数](docs/ja/reference/search.md)、[アプリから読む](docs/ja/reference/client.md)、[CLI](docs/ja/reference/cli.md)、[デプロイ先](docs/ja/reference/hosts.md)、[プラグインを作る](docs/ja/reference/plugins.md)、[スクリプトからビルドと検査をする](docs/ja/reference/scripts.md)、[import できるパス](docs/ja/reference/entries.md)、[仕組みと低水準の API](docs/ja/reference/internals.md)、[互換性](docs/ja/reference/compatibility.md)
- [設計](docs/ja/design.md)

[3 つのサービスの例](examples/README.ja.md)もあります。
