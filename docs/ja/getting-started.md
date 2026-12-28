---
description: 美術館の作品を検索できるページを、空のフォルダから作って公開するまでの手順。
sidebar:
  order: 2
---

# はじめに

美術館の作品を題名で検索できるページを作り、公開できる状態にします。データベースや API のサーバーは使いません。

![完成したページ。検索欄に LAMP と入力し、該当する 3 つの作品と作者が表示されている](getting-started.png)

最初は 6 件のデータで作ります。ページが完成したら、ページを変えずにデータを 16 万件に増やします。

始める前に、Node.js 22.18 以降をインストールしてください。

## 1. プロジェクトを作る

```sh
mkdir art-search && cd art-search
npm init -y
npm pkg set type=module scripts.dev="vite" scripts.build="sdb build && vite build"
npm install static-db-builder vite
```

`vite` は、作ったページを手元で表示し、公開用のファイルにまとめるツールです。

次の `.gitignore` を作ります。コマンドで作り直せるファイルを、Git に入れないための設定です。

```text
# .gitignore
node_modules/
dist/
public/sdb/
.sdb/
moma.csv
```

## 2. データを用意する

次の内容を `artworks.csv` という名前で保存します。

```csv
id,title,artist,department
1962,Anywhere Lamp,Greta Von Nessen,Architecture & Design
2449,Ceiling Lamp,Marianne Brandt,Architecture & Design
56618,Untitled Film Still #21,Cindy Sherman,Photography
78682,Broadway Boogie Woogie,Piet Mondrian,Painting & Sculpture
79802,The Starry Night,Vincent van Gogh,Painting & Sculpture
81901,Cat Lamp,Alexander Calder,Painting & Sculpture
```

ニューヨーク近代美術館（MoMA）が [CC0](https://creativecommons.org/publicdomain/zero/1.0/deed.ja) で公開している[所蔵作品のデータ](https://github.com/MuseumofModernArt/collection)（[DOI](https://doi.org/10.5281/zenodo.25529495)）から、6 件を抜き出したものです。

## 3. どう検索するかを書く

`sdb.config.ts` を作ります。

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

自分のデータで作るときは、公開してはいけない列に注意してください。何も書かなければ、CSV のすべての列が公開されます。公開する列だけを選ぶには、設定に `select: { artworks: ["id", "title"] }` のように書きます。

## 4. 検索用のファイルを作る

```sh
npx sdb build
```

CSV から読み取った列の型が表示されます。

```text
artworks.id  integer()
artworks.title  text()
artworks.artist  text()
artworks.department  text()
```

次のファイルができます。

- `public/sdb/`: 検索用のファイルです。まとめて「インデックス」と呼びます。ページと一緒に公開します。
- `src/sdb.generated.ts`: ページのプログラムから検索を呼び出すためのコードです。Git に入れます。
- `.sdb/`: ビルドのときに使う、元データのコピーです。Git に入れず、公開もしません。

## 5. Node.js から検索する

ページを作る前に、検索できることを確認します。`try.ts` を作ります。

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

`files` は、手元のフォルダからファイルを読むための関数です。ブラウザで検索するときは必要ありません。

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

検索の結果は、いつも配列です。見つからなければ、空の配列になります。

## 6. 検索ページを作る

4 つのファイルを作ります。1 つ目は `index.html` です。検索欄、部門のメニュー、結果の一覧を置きます。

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

2 つ目は `src/search.ts` です。設定に書いた `search` を呼び出します。`contains` は 2 文字以上で検索するので、1 文字のときは検索しません。

```ts
// src/search.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, { limit: 20, ...(department && { where: { department } }) })
```

3 つ目は `src/main.ts` です。検索欄かメニューが変わるたびに検索し、結果を表示します。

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

4 つ目は `vite.config.ts` です。存在しないファイルを求められたときに、Vite が 404 を返すようにします。公開先のサーバーと同じ動作です。

```ts
// vite.config.ts
export default { appType: "mpa" }
```

ページを表示します。

```sh
npm run dev
```

表示されたアドレス（通常は `http://localhost:5173`）をブラウザで開き、`LAMP` と入力します。3 つの作品が表示されます。部門で Painting & Sculpture を選ぶと、1 つになります。

## 7. 公開する

```sh
npm run build
```

`dist/` フォルダに、ページとインデックスができます。このフォルダを、GitHub Pages や Cloudflare などの静的サイトのホスティングに置くと公開できます。

`https://<ユーザー名>.github.io/<リポジトリ名>/` のように、アドレスの途中から始まるサイトでは、次の 2 か所を変えます。

- `src/search.ts` に `createClient(search, { from: import.meta.env.BASE_URL })` と書きます。`import.meta.env.BASE_URL` は、Vite がサイトの場所に置き換えます。
- `package.json` の `vite build` を `vite build --base=/<リポジトリ名>/` に変えます。

データを更新するときは、CSV を書き換えて `npm run build` をもう一度実行し、`dist/` を置き直します。

ここまでで、検索ページは完成です。続きでは、検索結果のテストを追加し、データを 16 万件に増やします。

## 8. 検索結果をテストする

設定やデータを変えると、検索結果の内容や順番も変わることがあります。`check` に検索と期待する結果を書くと、ビルドのたびにテストできます。結果が違うときはビルドが止まり、前に作ったインデックスが残ります。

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

試しに、設定の `contains("title"` を `contains("artist"` に変えて、`npx sdb build` を実行します。題名ではなく作者の名前を検索するようになるので、テストが失敗し、ビルドが止まります。

```text
Error: Cat Lamp が見つかりません
```

確認できたら、`title` に戻します。

## 9. 16 万件に増やす

MoMA の全所蔵作品のデータ（74 MB）をダウンロードします。

```sh
curl -L -o moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/6aa8da0a95e87ca67ed248577bf102a5c33afb40/Artworks.csv
```

このファイルは、列の名前がこれまでの CSV と違います。`views()` を使うと、SQL で列の名前を変えたテーブルを作れます。`sdb.config.ts` に次の行を追加します。

```ts
import { views } from "static-db-builder/source/views"
```

`source` を次のように書き換えます。

```ts
source: views(csv({ moma: "./moma.csv" }), {
  artworks: `
    select ObjectID::integer as id, Title as title, coalesce(Artist, '') as artist, Department as department
    from moma where Title is not null`,
}),
```

もう一度ビルドします。1 分ほどかかります。

```sh
npx sdb build
```

ページのファイルは、どれも変更しません。ページを読み込み直して、`lamp` や `starry night` を検索してください。

1 回の検索で読むファイルの量は、次の `measure.ts` で確認できます。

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

280 件を見つけるために読んだのは、7 個のファイル、合計 0.18 MB です。ページで使う 4 つの列を CSV のままダウンロードすると、14 MB（圧縮しても 2.6 MB）になります。

検索で読む量が少ないのは、SDB がインデックスを約 2,000 個のファイルに分け、検索語に応じて必要なファイルだけを読むからです。その代わり、公開先に置くファイルは合計 118 MB と、元の CSV より大きくなります。

## 次にすること

- 自分のデータで作る: [文字列検索、条件検索、SQL](guide/tables.md)で検索の種類を選びます。
- React から使う、検索の API を作る: [アプリへの組み込み](guide/apps.md)
- 毎週、自動でデータを更新する: [GitHub Actions での定期更新](guide/schedule.md)
- 入力の途中で候補を出す: [オートコンプリート](guide/tables.md#オートコンプリート)
- エラーが出た: [トラブルシューティング](troubleshooting.md)
