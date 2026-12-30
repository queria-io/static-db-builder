# <img src="https://raw.githubusercontent.com/udus122/static-db-builder/main/docs/sdb.svg" alt="" width="36" height="36"> SDB（Static Database Builder）

[English](README.md) | 日本語

SDB は、CSV などのデータを、Web サイトやアプリから検索できるようにするライブラリです。データベースのサーバーは使いません。

データから検索用のファイルを作り、サイトと一緒に置きます。アプリは検索のたびに、必要なファイルだけを読みます。[青空文庫の作品を検索するデモ](https://sdb.staticdatabase.org/ja/live-demo/)で試せます。

サンプルのデータを検索できるページから始めるときは、次のコマンドを実行します。

```sh
npx static-db-builder init my-search
cd my-search
npm install
npm run dev
```

今のプロジェクトに追加するときは、インストールします。

```sh
npm install static-db-builder
```

Node.js 22.18 以降が必要です。

SSTable の展開には既定で `fzstd` を使います。`node:zlib` の `zstdDecompressSync` が使える環境では、Node.js の起動時に `--conditions=sdb-native-zstd` を付けるか、バンドラーの解決条件に `sdb-native-zstd` を加えると、ネイティブの展開処理を使えます。索引の再作成は不要です。ブラウザーでは既定の設定を使ってください。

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

- [概要](docs/ja/index.md)と、検索ページを作るチュートリアルの[はじめに](docs/ja/getting-started.md)
- ガイド: [エンジンの比較](docs/ja/guides/engines.md)、[文字列検索、条件検索、SQL](docs/ja/guides/tables.md)、[あいまい検索](docs/ja/guides/similar.md)、[ベクトル検索](docs/ja/guides/vector.md)、[SQLite での SQL 検索](docs/ja/guides/sqlite.md)、[地理空間検索](docs/ja/guides/places.md)、[全文検索](docs/ja/guides/articles.md)、[グラフ探索](docs/ja/guides/graph.md)、[アプリへの組み込み](docs/ja/guides/apps.md)、[検索結果のテスト](docs/ja/guides/check.md)、[ベンチマーク](docs/ja/guides/benchmark.md)、[設定の最適化](docs/ja/guides/optimize.md)、[デプロイとロールバック](docs/ja/guides/deploy.md)、[GitHub Actions での定期更新](docs/ja/guides/schedule.md)、[トラブルシューティング](docs/ja/guides/troubleshooting.md)
- リファレンス: [設定](docs/ja/reference/config.md)、[検索関数](docs/ja/reference/search.md)、[クライアント API](docs/ja/reference/client.md)、[CLI](docs/ja/reference/cli.md)、[デプロイ先](docs/ja/reference/hosts.md)、[プラグイン開発](docs/ja/reference/plugins.md)、[ビルドと検査の API](docs/ja/reference/scripts.md)、[エントリーポイント](docs/ja/reference/entries.md)、[内部構造と低レベル API](docs/ja/reference/internals.md)、[互換性](docs/ja/reference/compatibility.md)
- [設計](docs/ja/design.md)

[3 つのサービスの例](examples/README.ja.md)もあります。
