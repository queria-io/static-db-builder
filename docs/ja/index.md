---
title: SDB – Static Database Builder
description: データベースのサーバーを使わずに、CSV などのデータを Web サイトやアプリから検索できるようにするライブラリ。
sidebar:
  label: 概要
  order: 1
---

SDB は、データを小さい検索用のファイルに分けます。アプリは、検索に必要なファイルだけを読みます。検索はブラウザや Cloudflare Workers の中で動くので、検索用のサーバーは必要ありません。

<picture>
  <source media="(max-width: 600px)" srcset="https://sdb.staticdatabase.org/concept-ja-narrow.png">
  <img src="https://sdb.staticdatabase.org/concept-ja.png" alt="データから sdb build で検索用のファイルを作り、静的ホスティングに置く。アプリは、多数のファイルのうち検索に必要なものだけを読む。" width="644" height="221" style="width: 100%; height: auto">
</picture>

[デモ](live-demo.md)で、青空文庫の約 1 万 8,000 作品の検索を試せます。

## 使い方

1. 設定ファイルに、データの場所と作りたい検索を書きます。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      search: contains("title", { filterBy: "category" }),
    },
  },
}
```

2. 検索用のファイルと、検索を呼び出すコードを作ります。

```sh
npx sdb build
```

3. 設定に書いた名前で、アプリから検索します。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

await db.items.byId("001")
await db.items.search("スピーカー", { where: { category: "音響" } })
```

[はじめに](getting-started.md)で、動くページを作る手順を説明しています。

## 向いているデータ

商品の一覧、住所、記事など、サイトを運営する人が更新するデータに向いています。

次の場合は、データベースのサーバーを使ってください。

- サイトの利用者がデータを書き込む
- 更新した内容を、数秒以内に検索結果に出す
- 利用者によって、見せるデータを変える（サイトに置いたファイルは、誰でもダウンロードできます）

## AI エージェントで使う

Claude Code、Codex、Cursor などに SDB の使い方を教えるスキルを追加できます。

```sh
npx skills add udus122/static-db-builder
```

## 次に読むもの

- [はじめに](getting-started.md): CSV から検索ページを作り、公開する
- [文字列検索、条件検索、SQL](guides/tables.md): 検索の種類を選ぶ
- [アプリへの組み込み](guides/apps.md): React で使う、検索の API を作る
- [デプロイとロールバック](guides/deploy.md): サイトや、Amazon S3 などのストレージに置く
- [トラブルシューティング](guides/troubleshooting.md): エラーを直す、検索結果に出ない原因を見つける
- [staticdatabase.org](https://staticdatabase.org/ja/): サーバーを使わずに検索する方法全般を知る（同じ開発者のサイト）
- [llms.txt](https://sdb.staticdatabase.org/llms.txt): 全ページの一覧
