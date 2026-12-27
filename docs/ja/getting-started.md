---
description: CSV から美術館の所蔵作品の検索ページを作る手順。空のフォルダから、公開できるページができるまで。
sidebar:
  order: 2
---

# はじめに

美術館の所蔵作品を、題名の一部と部門で検索できるページを作ります。検索はブラウザで動き、静的なファイルを読むので、データベースや API のサーバーは必要ありません。はじめは 6 件で作り、後半で全所蔵作品の 16 万件に増やして、1 回の検索で読む量を測ります。

![完成したページ。検索欄に LAMP と入力し、該当する 3 つの作品と作者が表示されている](getting-started.png)

TypeScript のファイルをそのまま実行できる Node.js 22.18 以降を使います。

## 1. プロジェクトを作る

```sh
mkdir art-search && cd art-search
npm init -y
npm pkg set type=module scripts.dev="vite" scripts.build="sdb build && vite build"
npm install static-db-builder vite
```

`static-db-builder` は検索用のファイルを作ります。ビルドだけで使う DuckDB も一緒に入ります。`vite` は、作業中のページの表示と、公開用のファイルの作成に使います。

ビルドで作り直せるファイルを Git に入れないように、`.gitignore` を作ります。

```text
# .gitignore
node_modules/
dist/
public/sdb/
.sdb/
moma.csv
```

## 2. データを用意する

次の内容を `artworks.csv` に保存します。ニューヨーク近代美術館（MoMA）が [CC0](https://creativecommons.org/publicdomain/zero/1.0/deed.ja) で公開している[所蔵作品のデータ](https://github.com/MuseumofModernArt/collection)（[DOI](https://doi.org/10.5281/zenodo.25529495)）から、6 件を抜き出したものです。

```csv
id,title,artist,department
1962,Anywhere Lamp,Greta Von Nessen,Architecture & Design
2449,Ceiling Lamp,Marianne Brandt,Architecture & Design
56618,Untitled Film Still #21,Cindy Sherman,Photography
78682,Broadway Boogie Woogie,Piet Mondrian,Painting & Sculpture
79802,The Starry Night,Vincent van Gogh,Painting & Sculpture
81901,Cat Lamp,Alexander Calder,Painting & Sculpture
```

## 3. 検索を定義する

`sdb.config.ts` を作り、データの場所と、アプリで使う検索を書きます。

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

- `artworks` はテーブルの名前で、ファイル名から決まります。
- `byId` と `search` は自由に決められる名前です。アプリでは、この名前の関数を呼び出します。
- `exact` は値の全体で、`contains` は値の一部で行を検索します。`filterBy` を付けると部門で絞り込めます。`contains` は大文字と小文字、全角と半角を区別しないので、大文字の `LAMP` や全角の「ＬＡＭＰ」でも「Lamp」が見つかります。
- インデックスにはファイルのすべての列が入り、ページを開ける人は誰でもダウンロードできます。自分のデータに原価やメールアドレスなど公開しない列があるときは、公開する列を `select: { artworks: ["id", "title"] }` のように書きます。

## 4. 検索用のファイルを作る

```sh
npx sdb build
```

ビルドすると、列ごとの型が表示されます。

```text
artworks.id  integer()
artworks.title  text()
artworks.artist  text()
artworks.department  text()
```

次の 3 つができます。

- `public/sdb/`: 検索用のファイル（インデックス）。ブラウザがここを読みます。
- `src/sdb.generated.ts`: 列の型と検索の一覧。アプリから読み込むので、Git に入れます。
- `.sdb/`: ビルドが読む元データのコピー。Git には入れず、公開もしません。

## 5. Node.js から検索する

ページを作る前に、`try.ts` を作って検索を確認します。ローカルのディスクからインデックスを読みます。

```ts
// try.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

const files = (path: string) =>
  readFile(`public/${path}`).then((data) => new Uint8Array(data).buffer, () => null)
const db = await createClient(search, { files })

const all = await db.artworks.search("lamp")
const sculptures = await db.artworks.search("lamp", { where: { department: "Painting & Sculpture" } })

console.log(all.map((artwork) => artwork.title))
console.log(sculptures.map((artwork) => artwork.title))
console.log(await db.artworks.byId(79802))
```

```sh
node try.ts
```

```text
[ 'Anywhere Lamp', 'Ceiling Lamp', 'Cat Lamp' ]
[ 'Cat Lamp' ]
[
  {
    id: 79802,
    title: 'The Starry Night',
    artist: 'Vincent van Gogh',
    department: 'Painting & Sculpture'
  }
]
```

どの検索も行の配列を返し、該当する行が無ければ空の配列を返します。値が重複しない列なら、先頭の行を取り出します: `const [artwork] = await db.artworks.byId(79802)`

TypeScript に対応したエディタでは、検索と列の名前が補完され、書き間違いも分かります。

## 6. 検索ページを作る

`index.html` に、検索欄、部門のメニュー、結果の一覧を置きます。

```html
<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <title>所蔵作品の検索</title>
  </head>
  <body>
    <form>
      <input name="text" type="search" placeholder="lamp" aria-label="題名" />
      <select name="department" aria-label="部門">
        <option value="">すべての部門</option>
        <option>Architecture &amp; Design</option>
        <option>Drawings &amp; Prints</option>
        <option>Painting &amp; Sculpture</option>
        <option>Photography</option>
      </select>
    </form>
    <ul id="results"></ul>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

`src/search.ts` を作ります。インデックスを開き、設定に書いた `search` を呼び出すファイルです。どのファイルを読むかは、SDB が検索語から決めます。

```ts
// src/search.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, { limit: 20, ...(department && { where: { department } }) })
```

`src/main.ts` を作ります。フォームと結果の一覧を扱うファイルで、フォームが変わるたびに `find` を呼び出します。

```ts
// src/main.ts
import { find } from "./search.ts"

const [form] = document.forms
const results = document.getElementById("results")

const read = () => {
  const data = new FormData(form)
  return { text: String(data.get("text")).trim(), department: String(data.get("department")) }
}

const line = (text: string) => {
  const li = document.createElement("li")
  li.textContent = text
  return li
}

const show = async () => {
  const { text, department } = read()
  const artworks = await find(text, department)
  const now = read()
  // 検索中にフォームが変わったら、その結果は使わない
  if (now.text !== text || now.department !== department) return
  results?.replaceChildren(...artworks.map(({ title, artist }) => line(`${title}, ${artist}`)))
}

form.addEventListener("input", show)
form.addEventListener("submit", (event) => event.preventDefault())
```

`vite.config.ts` を作ります。こう設定すると、Vite は存在しないファイルへのリクエストに、静的なホスティングと同じように 404 を返します。既定では `index.html` を返すので、検索がそれを読んでエラーになります。

```ts
// vite.config.ts
export default { appType: "mpa" }
```

クライアントは、サイトの直下からインデックスを読みます。Vite は `public` フォルダの内容をサイトの直下で配信します。`contains` には 2 文字以上が必要なので、それより短い入力では `find` が空の結果を返します。表示するのは先頭の 20 件です。データが多いと、すべて 1 つの部門になることがあります。[絞り込む](guide/tables.md#絞り込む)を参照してください。

ページを表示します。

```sh
npm run dev
```

表示されたアドレス（通常は `http://localhost:5173`）を開き、`LAMP` と入力すると、3 つの作品が出ます。部門で Painting & Sculpture を選ぶと 1 つになります。

## 7. ビルドのたびに結果を確認する

データが変わると、出るはずの作品が検索に出なくなることがあります。設定に `check` を追加すると、新しいインデックスに切り替える前に検索結果を確認できます。

```ts
// sdb.config.ts
import assert from "node:assert/strict"
import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"
import type { Database } from "./src/sdb.generated.ts"

export default {
  source: csv("./artworks.csv"),
  indexes: {
    artworks: {
      byId: exact("id"),
      search: contains("title", { filterBy: "department" }),
    },
  },
  check: {
    async expect(db: Database) {
      const artworks = await db.artworks.search("lamp", { where: { department: "Painting & Sculpture" } })
      assert(artworks.some((artwork) => artwork.title === "Cat Lamp"), "Cat Lamp が見つかりません")
    },
  },
}
```

`artworks.csv` から「Cat Lamp」の行を消して、`npx sdb build` を実行します。ビルドは次のエラーで止まり、`public/sdb/` には前のインデックスが残ります。

```text
Error: Cat Lamp が見つかりません
```

消した行を戻し、好きな作品を 1 行追加して、もう一度ビルドします。ページを読み込み直すと、追加した作品を検索できます。

## 8. 16 万件から検索する

6 件なら、一覧を全部ダウンロードしてブラウザで絞り込む方法でも検索できます。次は、その方法ではダウンロードが大きすぎる MoMA の全所蔵作品で試します。データを `moma.csv` としてダウンロードします（74 MB）。

```sh
curl -L -o moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/6aa8da0a95e87ca67ed248577bf102a5c33afb40/Artworks.csv
```

このファイルは列が多く、列の名前も違います。`sdb.config.ts` で `views` を読み込み、`source` を変えて、SQL でテーブル `artworks` を作ります。

```ts
import { views } from "static-db-builder/source/views"
```

```ts
source: views(csv({ moma: "./moma.csv" }), {
  artworks: `
    select ObjectID::integer as id, Title as title, coalesce(Artist, '') as artist, Department as department
    from moma where Title is not null`,
}),
```

```sh
npx sdb build
```

このビルドには 1 分ほどかかります。`src/sdb.generated.ts` は変わらないので、ページを直す必要はありません。読み込み直して `lamp` や `starry night` を検索します。1 回の検索で読む量は、`measure.ts` を作って調べます。

```ts
// measure.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

const files = (path: string) =>
  readFile(`public/${path}`).then((data) => new Uint8Array(data).buffer, () => null)
const reads: number[] = []
const db = await createClient(search, { files, onRead: (_path, bytes) => reads.push(bytes) })

const artworks = await db.artworks.search("lamp")
console.log({ artworks: artworks.length, files: reads.length, bytes: reads.reduce((a, b) => a + b, 0) })
```

```sh
node measure.ts
```

```text
{ artworks: 280, files: 7, bytes: 180772 }
```

ページで使う 4 つの列だけを CSV にすると 14 MB、圧縮しても 2.6 MB あります。この検索は 0.18 MB を読んで、280 件を見つけました。インデックスは元の CSV より大きく、全部のファイルを合わせて 118 MB です。

もう一度ビルドしたときに、SDB は次の処理をしました。

- インデックスを 2,000 個のファイルに分けました。検索は、そのうち必要なファイルを読みます。変えた設定は `source` の 1 か所です。
- 必要なファイルを探すコードを、同じ設定から生成しました。そのため、アプリの読み方とインデックスの形式は常に一致します。
- 手順 7 で書いた検査を、新しいインデックスで実行しました。

インデックスをクラウドのストレージに移すときは、設定の `host` を変えます。別のファイル形式を試すときは、検索の関数を変えます。`sdb benchmark` を使うと、変える前と後を自分のデータで比較できます。[検索の設定を比較して選ぶ](guide/benchmark.md)を参照してください。

## 9. 公開する

```sh
npm run build
```

インデックスを作り、検索結果を確認してから、サイト全体を `dist/` に書き出します。このフォルダを、GitHub Pages や Cloudflare などの静的なホスティングに置きます。`https://<ユーザー名>.github.io/<リポジトリ名>/` のようにドメインの直下でない場所に置くときは、`createClient(search, { from: "/<リポジトリ名>/" })` と書き、ページを `vite build --base=/<リポジトリ名>/` でビルドします。

データを更新するときは、CSV のファイルを変えて `npm run build` を実行し、`dist/` を置き直します。

## 次にすること

- このプロジェクトに、補完、SQL、似た作品の検索を追加する: [検索の種類を増やす](more-searches.md)は、このページの続きです。
- 自分のテーブルで試す: データに合う検索は[エンジンを選ぶ](guide/engines.md)、Parquet のファイルや列の型は[設定](reference/config.md)にあります。
- 並べ替え、条件の組み合わせ、SQL を使う: [テーブルを検索する](guide/tables.md)
- アプリをデプロイせずにデータを更新する: [デプロイして切り替える](guide/deploy.md)の手順で、インデックスをクラウドのストレージに置きます。
- 毎週作り直して公開する: [データを定期的に更新する](guide/schedule.md)に、このページ用の GitHub Actions のワークフローがあります。
- React で使う、Cloudflare Workers や Node.js で検索 API を作る: [アプリから検索する](guide/apps.md)
