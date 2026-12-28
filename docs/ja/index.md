---
title: SDB – Static Database Builder
description: データベースのサーバーを使わずに、CSV などのデータを Web サイトやアプリから検索できるようにするライブラリ。
sidebar:
  label: 概要
  order: 1
---

SDB は、データから検索用のファイルを作ります。そのファイルをサイトと一緒に置くと、アプリは検索のたびに必要なファイルだけを読み、結果を表示できます。

<picture>
  <source media="(max-width: 600px)" srcset="https://sdb.staticdatabase.org/server-and-sdb-ja-narrow.png">
  <img src="https://sdb.staticdatabase.org/server-and-sdb-ja.png" alt="データベースのサーバーを使う検索では、アプリが API サーバーを通してデータベースを検索するので、サーバーを動かし続ける。SDB を使う検索では、npx sdb build で元データから検索用のファイルを作ってサイトと一緒に置き、アプリが必要なファイルだけを読む。作品 16 万件の検索では、約 2,000 個（116 MB）のファイルから 10 個（約 200 KB）を読む。" width="644" height="436" style="width: 100%; height: auto">
</picture>

## 試す

ニューヨーク近代美術館（MoMA）の[所蔵作品](https://github.com/MuseumofModernArt/collection) 16 万件を、題名で検索できます。検索欄の下に、読んだファイルの数とサイズが表示されます。

<iframe src="/demo/?lang=ja" title="作品を検索する" loading="lazy" style="width: 100%; height: 480px; border: 0"></iframe>

[大きい画面で開く](https://sdb.staticdatabase.org/demo/?lang=ja) / [ソースコードを見る](https://github.com/udus122/static-db-builder/tree/main/site/demo)

## 使い方

設定ファイルに、データの場所と、作りたい検索を書きます。次の例は、`items.csv` を ID と商品名で検索できるようにします。商品名の検索は、分類で絞り込めます。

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

コマンドを実行すると、検索用のファイルと、検索を呼び出すためのコードができます。

```sh
npx sdb build
```

アプリでは、設定に書いた名前で検索を呼び出します。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

await db.items.byId("001")
await db.items.search("スピーカー", { where: { category: "音響" } })
```

実際に動くページを作る手順は、[はじめに](getting-started.md)にあります。

## 向いているデータ

商品の一覧、住所、会社の一覧、記事など、サイトを運営する人が更新するデータに向いています。データを更新したら、`npx sdb build` を実行してファイルを作り直します。

次の場合は、データベースのサーバーを使ってください。

- サイトの利用者がデータを書き込む。
- 更新した内容を、数秒以内に検索結果に出す必要がある。
- 利用者によって、見せるデータを変える。SDB で作ったファイルをサイトに置くと、誰でもすべての内容をダウンロードできます。

## 仕組み

<picture>
  <source media="(max-width: 600px)" srcset="https://sdb.staticdatabase.org/overview-ja-narrow.svg">
  <img src="https://sdb.staticdatabase.org/overview-ja.svg" alt="SDB は元データと sdb.config.ts を読み、静的ファイルのインデックスと型付きの検索関数を作る。アプリは検索関数を呼び出し、HTTP でインデックスを読む" width="644" height="290" style="width: 100%; height: auto">
</picture>

SDB が作る検索用のファイルを「インデックス」と呼びます。インデックスは小さいファイルに分かれていて、検索のときは、SDB が生成したコードがその中から必要なファイルを選んで読みます。

- インデックスは、サイトのフォルダのほか、Amazon S3、Google Cloud Storage、Cloudflare R2 にも置けます。前のバージョンに戻すこともできます。[デプロイして切り替える](guide/deploy.md)
- 期待する検索結果を設定に書いておくと、結果が違うときに公開を止められます。[検索結果を確認する](guide/check.md)

データベースのサーバーを使わずに検索する方法全般は、同じ開発者のサイト [staticdatabase.org](https://staticdatabase.org/ja/) で解説しています。

## AI エージェントで使う

Claude Code、Codex、Cursor などのエージェントに SDB の使い方を教えるスキルがあります。プロジェクトのフォルダで次のコマンドを実行します。

```sh
npx skills add udus122/static-db-builder
```

英語のドキュメントは、npm のパッケージの `node_modules/static-db-builder/docs/` にも入っています。全ページの一覧は [llms.txt](https://sdb.staticdatabase.org/llms.txt) にあります。

## 次に読むもの

- [はじめに](getting-started.md): CSV から検索ページを作り、公開する
- [テーブルを検索する](guide/tables.md): 検索の種類を選ぶ
- [アプリから検索する](guide/apps.md): React で使う、検索の API を作る
- [困ったとき](troubleshooting.md): エラーを直す、検索結果に出ない原因を見つける
