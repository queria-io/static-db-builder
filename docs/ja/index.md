---
title: SDB
description: 表のデータから検索用のファイルを作り、そのファイルを読む検索の関数をアプリ用に生成するライブラリ。
sidebar:
  label: はじめに
  order: 1
---

SDB（Static Database Builder）は、CSV、Parquet、FDL の表から検索用のファイル（索引）を作り、そのファイルを読む検索の関数をアプリ用に生成するライブラリです。索引は静的なファイルなので、データベースのサーバーを動かさずに、静的サイトやクラウドのストレージに置いて検索できます。

## SDB がすること

- 元データを読み、列の型を決めます。
- 検索ごとに、1 回の検索で読む量が少なくなるようにファイルを分けて書きます。
- 書いたファイルが、置き場所のファイル数と大きさの上限に収まるかを確かめます。
- 設定に書いた検索を新しい索引で実行し、期待と違えば前の索引を残します。
- アプリから呼ぶ検索の関数と、列の型を TypeScript で生成します。
- クラウドのストレージに索引を置き、新しいバージョンに切り替えます。前のバージョンにも戻せます。

## インストール

```sh
npm install static-db-builder
```

ビルドに使う DuckDB も一緒に入ります。アプリが読み込む `static-db-builder/client` は DuckDB を読み込まないので、アプリのバンドルに DuckDB は入りません。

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

`npx sdb build` を実行すると、次の 2 つができます。

- `public/sdb/`: 検索用の索引。サイトと一緒に配信します。Git には入れません
- `src/sdb.generated.ts`: 列の型と検索の一覧。アプリから読み込みます。Git に入れます

アプリでは、生成した `search` を `createClient` に渡して検索します。

```ts
import { createClient, httpFiles } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search, { files: httpFiles("/") })

await db.items.byId("001")
await db.items.suggest("防水")
await db.items.search("スピーカー", { where: { category: "音響" } })
type Item = Rows["items"]
```

## 次に読むもの

- [表を検索する](guide/tables.md): 探し方の選び方、絞り込み、自由な条件、SQL
- [検索結果を確かめる](guide/check.md): ビルドのたびに期待する結果を確かめる
- [デプロイして切り替える](guide/deploy.md): クラウドのストレージやサーバーに置く
- [設計](design.md): 用語、扱う範囲、本体とプラグインの分担

## staticdatabase.org との関係

[staticdatabase.org](https://staticdatabase.org) は、静的データベース全般を解説するサイトです。運営者は SDB の開発者と同じです。SDB は静的データベースを作る道具の一つで、標準仕様や公式の実装ではありません。
