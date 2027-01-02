# <img src="https://raw.githubusercontent.com/udus122/static-db-builder/main/docs/sdb.svg" alt="" width="36" height="36"> SDB（Static Database Builder）

[English](README.md) | 日本語

SDB は、CSV や Parquet などのデータから検索インデックスと型付きの TypeScript 検索関数を生成するライブラリです。生成したインデックスを静的サイトやオブジェクトストレージに配置すると、ブラウザや Cloudflare Workers・Node.js から直接検索できます。データベースサーバーは不要です。

[青空文庫の作品を検索するデモ](https://sdb.staticdatabase.org/ja/live-demo/)で動作を試せます。

サンプルデータ入りのプロジェクトから始めるには、次を実行します。

```sh
npx static-db-builder init my-search
cd my-search
npm install
npm run dev
```

既存のプロジェクトに追加するには、パッケージをインストールします。

```sh
npm install static-db-builder
```

Node.js 22.18 以降が必要です。

## 使い方

`sdb.config.ts` にデータソースと検索インデックスを定義します。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact, prefix } from "static-db-builder/engine/parquet"

export default {
  source: csv("./artworks.csv"),
  indexes: {
    artworks: {
      byId: exact("id"),
      suggest: prefix("title"),
      search: contains("title", { filterBy: "department" }),
    },
  },
}
```

`npx sdb build` を実行すると次のファイルが生成されます。

- `public/sdb/`: 生成されたインデックスファイル。サイトと一緒に公開します（Git には含めません）。
- `src/sdb.generated.ts`: アプリから検索を呼び出すための型付き定義。Git にコミットします。
- `.sdb/`: ビルド用の元データキャッシュ。Git には含めず、公開もしないでください。

設定で定義したインデックス名を使い、アプリからクエリを実行します。

```ts
import { createClient } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search)

await db.artworks.byId(1962)
await db.artworks.suggest("Lamp")
await db.artworks.search("lamp", { where: { department: "Architecture & Design" } })
type Artwork = Rows["artworks"]
```

題名の[検索結果をページごとに表示する](https://sdb.staticdatabase.org/ja/guides/tables/#部分一致の結果をページごとに表示する)には、`db.artworks.search.page("lamp", { limit: 20 })` を使います。候補は既定では分割しません。`contains()` に `postingRows: "auto"` を指定するとビルド時に分割件数を決めます。正の整数で件数を指定することもできます。値を小さくすると先頭ページの読み取り量を抑えられる一方、ファイル数が増えます。[`sdb optimize`](docs/ja/guides/optimize.md) で実際の検索例に合う値を比較できます。入力中に検索する場合は、[`signal` を渡して前の検索を中止](docs/ja/reference/search.md#入力が変わったら検索を中止する)できます。

デフォルトでは元データの全列がインデックスに含まれます。`select` で公開する列を限定する方法や、空のディレクトリから検索ページを作って公開する手順は、[はじめに](https://sdb.staticdatabase.org/ja/getting-started/)を参照してください。

## AI エージェントで使う

Claude Code、Codex、Cursor などの AI エージェント向けに、SDB のスキルをインストールできます。プロジェクトルートで次を実行してください。

```sh
npx skills add udus122/static-db-builder
```

英語のドキュメントは npm パッケージ内の `node_modules/static-db-builder/docs/` にも同梱されています。

## ドキュメント

- [概要](docs/ja/index.md)、[デモ](docs/ja/live-demo.md)、[はじめに](docs/ja/getting-started.md)
- ガイド: [エンジンの比較](docs/ja/guides/engines.md)、[文字列検索、条件検索、SQL](docs/ja/guides/tables.md)、[全文検索](docs/ja/guides/articles.md)、[地理空間検索](docs/ja/guides/places.md)、[あいまい検索](docs/ja/guides/similar.md)、[ベクトル検索](docs/ja/guides/vector.md)、[SQLite での SQL 検索](docs/ja/guides/sqlite.md)、[グラフ探索](docs/ja/guides/graph.md)、[データソースと SQL ビュー](docs/ja/guides/sources.md)、[アプリへの組み込み](docs/ja/guides/apps.md)、[検索結果のテスト](docs/ja/guides/check.md)、[デプロイとロールバック](docs/ja/guides/deploy.md)、[GitHub Actions での定期更新](docs/ja/guides/schedule.md)、[ベンチマーク](docs/ja/guides/benchmark.md)、[設定の最適化](docs/ja/guides/optimize.md)、[トラブルシューティング](docs/ja/guides/troubleshooting.md)
- リファレンス: [設定](docs/ja/reference/config.md)、[検索関数](docs/ja/reference/search.md)、[クライアント API](docs/ja/reference/client.md)、[CLI](docs/ja/reference/cli.md)、[デプロイ先](docs/ja/reference/hosts.md)、[互換性](docs/ja/reference/compatibility.md)、[プラグイン開発](docs/ja/reference/plugins.md)、[ビルドと検査の API](docs/ja/reference/scripts.md)、[エントリーポイント](docs/ja/reference/entries.md)、[内部構造と低レベル API](docs/ja/reference/internals.md)
- [設計](docs/ja/(developers)/design.md)

[3 つのサービスの例](examples/README.ja.md)もあります。

## FDL の読み取り

`@queria-io/fdl@0.42` を開発依存に追加し、[設定例](docs/ja/reference/config.md)の `fdl()` にデータセットの URL を渡します。DuckDB は指定したバージョンの Iceberg カタログを読み取ります。
