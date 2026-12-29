---
description: 美術館の作品を検索できるページを、空のフォルダから作って公開するまでの手順。
sidebar:
  order: 2
---

# はじめに

美術館の作品を題名で検索できるページを作り、公開できる状態にします。データベースや API のサーバーは使いません。

![完成したページ。検索欄に LAMP と入力し、該当する 3 つの作品と作者が表示されている](../getting-started.png)

始める前に、Node.js 22.18 以降をインストールしてください。

## 1. プロジェクトを作る

```sh
npx static-db-builder init art-search
cd art-search
npm install
npm run dev
```

表示されたアドレス（通常は `http://localhost:5173`）をブラウザで開き、`LAMP` と入力します。3 つの作品が表示されます。部門で Painting & Sculpture を選ぶと、1 つになります。

## 2. 設定を見る

プロジェクトには、次のファイルがあります。

| ファイル | 内容 |
|---|---|
| `artworks.csv` | 検索するデータ。6 件の作品 |
| `sdb.config.ts` | データの場所と、作りたい検索 |
| `src/search.ts` | 検索を呼び出すコード |
| `index.html`、`src/main.ts` | 検索欄、部門のメニュー、結果を表示するページ |

6 件の作品は、ニューヨーク近代美術館（MoMA）が [CC0](https://creativecommons.org/publicdomain/zero/1.0/deed.ja) で公開している[所蔵作品のデータ](https://github.com/MuseumofModernArt/collection)（[DOI](https://doi.org/10.5281/zenodo.25529495)）から抜き出したものです。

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

`indexes` に、作りたい検索を並べます。この設定では、テーブル `artworks` に 2 つの検索を作ります。テーブルの名前は、CSV のファイル名と同じです。

- `byId` は、`id` が一致する作品を返します。
- `search` は、題名に検索語を含む作品を返します。`filterBy` に書いた `department`（部門）で絞り込むこともできます。大文字と小文字、全角と半角は区別しません。

`byId` と `search` は検索の名前で、自由に決められます。

`src/search.ts` は、設定に書いた名前 `search` で検索を呼び出します。`contains` は 2 文字以上で検索するので、1 文字のときは検索しません。

```ts
// src/search.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, { limit: 20, ...(department && { where: { department } }) })
```

## 3. データを変える

`artworks.csv` に 1 行追加します。

```csv
1,Paper Lamp,Your Name,Architecture & Design
```

ページは表示したまま、別のターミナルで `art-search` を開き、検索用のファイルを作り直します。その後、ページを読み込み直して `lamp` を検索します。追加した行が表示されます。

```sh
npx sdb build
```

自分の CSV を使うときは、CSV をプロジェクトに置き、`sdb.config.ts` の `source`、テーブルの名前、列の名前を書き換えます。それに合わせて、`src/search.ts` と `src/main.ts` の名前と、`index.html` のメニューの選択肢も変えます。

公開してはいけない列に注意してください。何も書かなければ、CSV のすべての列が公開されます。公開する列だけを選ぶには、設定に `select: { artworks: ["id", "title", "artist", "department"] }` のように書きます。

`npx sdb build` を実行すると、次のファイルができます。`npm run dev` と `npm run build` も、中で同じコマンドを実行します。

- `public/sdb/`: 検索用のファイルです。まとめて「インデックス」と呼びます。ページと一緒に公開します。
- `src/sdb.generated.ts`: ページのプログラムから検索を呼び出すためのコードです。Git に入れます。
- `.sdb/`: ビルドのときに使う、元データのコピーです。Git に入れず、公開もしません。

## 4. 公開する

```sh
npm run build
```

`dist/` フォルダに、ページとインデックスができます。このフォルダを、GitHub Pages や Cloudflare などの静的サイトのホスティングに置くと公開できます。

`https://<ユーザー名>.github.io/<リポジトリ名>/` のように、アドレスの途中から始まるサイトでは、次の 2 か所を変えます。

- `src/search.ts` に `createClient(search, { from: import.meta.env.BASE_URL })` と書きます。`import.meta.env.BASE_URL` は、Vite がサイトの場所に置き換えます。
- `package.json` の `vite build` を `vite build --base=/<リポジトリ名>/` に変えます。

データを更新するときは、CSV を書き換えて `npm run build` をもう一度実行し、`dist/` を置き直します。

## 5. 自分のアプリに組み込む

すでにあるアプリに同じ検索を追加するときは、アプリのフォルダで次の作業をします。

1. `npm install static-db-builder` を実行します。`package.json` に `"type": "module"` があることも確認します。
2. データと `sdb.config.ts` を置き、`npx sdb build` を実行します。
3. `package.json` で、アプリのビルドのコマンドの前に `sdb build &&` を追加します。
4. `.gitignore` に `public/sdb/` と `.sdb/` を追加します。

その後、アプリのコードから検索を呼び出します。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)
const artworks = await db.artworks.search("lamp")
```

React から使う方法と、Cloudflare Workers などで検索の API を作る方法は、[アプリへの組み込み](guides/apps.md)にあります。

[デモ](live-demo.md)は、同じ方法で約 1 万 8,000 件の作品を検索し、1 回の検索で読む量も表示します。

## 次にすること

- 自分のデータで作る: [文字列検索、条件検索、SQL](guides/tables.md)で検索の種類を選びます。
- 検索結果が期待と違うときにビルドを止める: [検索結果のテスト](guides/check.md)
- 設定ごとの処理速度を比較する: [ベンチマーク](guides/benchmark.md)
- 毎週、自動でデータを更新する: [GitHub Actions での定期更新](guides/schedule.md)
- 入力の途中で候補を出す: [オートコンプリート](guides/tables.md#オートコンプリート)
- エラーが出た: [トラブルシューティング](guides/troubleshooting.md)
