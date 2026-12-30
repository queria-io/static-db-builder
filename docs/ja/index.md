---
title: SDB – Static Database Builder
description: CSV や Parquet などのデータから検索インデックスと TypeScript の検索関数を生成するライブラリ。
sidebar:
  label: 概要
  order: 1
---

SDB は、CSV や Parquet などのデータから検索インデックスと型付きの TypeScript 検索関数を生成するライブラリです。生成したインデックスを静的サイトやオブジェクトストレージに配置すると、ブラウザや Cloudflare Workers・Node.js から直接検索できます。データベースサーバーは不要です。

<picture>
  <source media="(max-width: 600px)" srcset="https://sdb.staticdatabase.org/concept-ja-narrow.png">
  <img src="https://sdb.staticdatabase.org/concept-ja.png" alt="データから sdb build でインデックスファイルを生成して静的ホスティングに配置し、アプリはクエリに必要なファイルだけを取得する" width="644" height="221" style="width: 100%; height: auto">
</picture>

[デモ](live-demo.md)で、青空文庫の約 1 万 8,000 作品をブラウザから検索できます。

## 使い方

1. `sdb.config.ts` にデータソースと検索インデックスを定義します。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"

export default {
  source: csv("./artworks.csv"),
  indexes: {
    artworks: {
      byId: exact("id"),
      search: contains("title", { filterBy: "department" }),
    },
  },
}
```

2. 検索インデックスと TypeScript クライアントを生成します。

```sh
npx sdb build
```

3. 設定で定義したインデックス名を使い、アプリからクエリを実行します。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

await db.artworks.byId("1962")
await db.artworks.search("lamp", { where: { department: "Architecture & Design" } })
```

同じデータを使って動く検索ページを作る手順は、[はじめに](getting-started.md)を参照してください。

## 向いているデータ

商品一覧、住所データ、記事など、サイト運営者が更新する読み取り中心のデータに向いています。

次の要件がある場合は、データベースサーバーを使ってください。

- ユーザーがデータを書き込む必要がある
- 更新内容を数秒以内に検索結果へ反映したい
- ユーザーごとに閲覧可能なデータを制限したい（公開したインデックスファイルは誰でもダウンロードできます）

## 関連ドキュメント

- [デモ](live-demo.md): ブラウザ上での動作デモ
- [はじめに](getting-started.md): CSV から検索ページを作って公開する
- [エンジンの比較](guides/engines.md): 用途に合った検索関数とエンジンを選ぶ
- [文字列検索、条件検索、SQL](guides/tables.md): 完全一致・前方一致・部分一致・条件検索・SQL を使う
- [アプリへの組み込み](guides/apps.md): 既存アプリ、React、検索 API への組み込み
- [デプロイとロールバック](guides/deploy.md): 静的サイトやクラウドストレージへの配信
- [トラブルシューティング](guides/troubleshooting.md): エラーの解決や、検索結果に出ない原因の調査
- [staticdatabase.org](https://staticdatabase.org/ja/): 静的データベース全般の解説

Claude Code、Codex、Cursor などの AI エージェント向けには、`npx skills add udus122/static-db-builder` でスキルを追加するか、[llms.txt](https://sdb.staticdatabase.org/llms.txt) を利用できます。
