---
description: CSV から商品の検索ページを作る手順。空のフォルダから、公開できるページができるまで。
sidebar:
  order: 2
---

# はじめに

商品の一覧を、名前の一部と分類で検索できるページを作ります。検索はブラウザで動き、静的なファイルを読むので、サーバーは要りません。

![完成したページ。検索欄にスピーカーと入力し、該当する 3 つの商品と価格が表示されている](getting-started.png)

TypeScript のファイルをそのまま実行できる Node.js 22.18 以降を使います。

## 1. プロジェクトを作る

```sh
mkdir product-search && cd product-search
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
```

## 2. データを用意する

次の内容を `items.csv` に保存します。

```csv
id,title,category,price
001,防水ボトル,台所,1800
002,小型スピーカー,音響,4500
003,卓上スピーカー,音響,7200
004,防水ケース,小物,2400
005,スピーカースタンド,小物,3100
006,コーヒーミル,台所,5600
```

## 3. 検索のしかたを書く

`sdb.config.ts` を作り、データの場所と、アプリで使う検索を書きます。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      search: contains("title", {
        filterBy: "category",
        normalize: ["nfkc", "lowercase"],
      }),
    },
  },
}
```

- `items` は表の名前で、ファイル名から決まります。
- `byId` と `search` は自由に決められる名前です。アプリでは、この名前の関数を呼び出します。
- `exact` は値の全体で、`contains` は値の一部で行を探します。`filterBy` を付けると分類で絞り込めます。`normalize` を付けると、半角の「ｽﾋﾟｰｶｰ」でも「スピーカー」が見つかります。

## 4. 検索用のファイルを作る

```sh
npx sdb build
```

ビルドすると、列ごとの型が表示されます。

```text
items.id  text()  warning: kept as text because numbers would change "001". Set types in csv() to convert it
items.title  text()
items.category  text()
items.price  integer()
```

`id` は、数値にすると `001` が `1` に変わるので文字列のままです。ここでは警告が出たままで構いません。次の 2 つができます。

- `public/sdb/`: 検索用のファイル（索引）。ブラウザがここを読みます。
- `src/sdb.generated.ts`: 列の型と検索の一覧。アプリから読み込むので、Git に入れます。

## 5. Node.js から検索する

ページを作る前に、`try.ts` を作って検索を確かめます。手元のディスクから索引を読みます。

```ts
// try.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

const files = async (path: string) => new Uint8Array(await readFile(`public/${path}`)).buffer
const db = await createClient(search, { files })

const all = await db.items.search("スピーカー")
const audio = await db.items.search("スピーカー", { where: { category: "音響" } })

console.log(all.map((item) => item.title))
console.log(audio.map((item) => item.title))
console.log(await db.items.byId("001"))
```

```sh
node try.ts
```

```text
[ '小型スピーカー', '卓上スピーカー', 'スピーカースタンド' ]
[ '小型スピーカー', '卓上スピーカー' ]
[ { id: '001', title: '防水ボトル', category: '台所', price: 1800 } ]
```

TypeScript に対応したエディタでは、検索と列の名前が補完され、書き間違いも分かります。

## 6. 検索ページを作る

`index.html` に、検索欄、分類のメニュー、結果の一覧を置きます。

```html
<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <title>商品の検索</title>
  </head>
  <body>
    <form>
      <input name="text" type="search" placeholder="スピーカー" aria-label="商品名" />
      <select name="category" aria-label="分類">
        <option value="">すべての分類</option>
        <option value="小物">小物</option>
        <option value="音響">音響</option>
        <option value="台所">台所</option>
      </select>
    </form>
    <ul id="results"></ul>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

`src/main.ts` を作ります。フォームが変わるたびに検索します。

```ts
// src/main.ts
import { createClient, httpFiles } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search, { files: httpFiles("/") })
const [form] = document.forms
const results = document.getElementById("results")

const read = () => {
  const data = new FormData(form)
  return { text: String(data.get("text")).trim(), category: String(data.get("category")) }
}

const find = async (text: string, category: string) =>
  text.length < 2 ? [] : db.items.search(text, category ? { where: { category } } : {})

const line = ({ title, price }: Rows["items"]) => {
  const li = document.createElement("li")
  li.textContent = `${title}: ${price} 円`
  return li
}

const show = async () => {
  const { text, category } = read()
  const items = await find(text, category)
  const now = read()
  // 検索中にフォームが変わったら、その結果は使わない
  if (now.text === text && now.category === category) results?.replaceChildren(...items.map(line))
}

form.addEventListener("input", show)
form.addEventListener("submit", (event) => event.preventDefault())
```

`httpFiles("/")` は、サイトの直下から索引を読みます。Vite は `public` フォルダの中身をサイトの直下で配信します。`contains` には 2 文字以上が必要なので、それより短い入力では `find` が空の結果を返します。

ページを表示します。

```sh
npm run dev
```

表示されたアドレス（通常は `http://localhost:5173`）を開き、「スピーカー」と入力すると、3 つの商品が出ます。分類で「音響」を選ぶと 2 つになります。

## 7. ビルドのたびに結果を確かめる

データが変わると、出るはずの商品が検索に出なくなることがあります。設定に `check` を加えると、新しい索引に切り替える前に検索結果を確かめられます。

```ts
// sdb.config.ts
import assert from "node:assert/strict"
import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"
import type { Database } from "./src/sdb.generated.ts"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      search: contains("title", {
        filterBy: "category",
        normalize: ["nfkc", "lowercase"],
      }),
    },
  },
  check: {
    async expect(db: Database) {
      const items = await db.items.search("スピーカー", { where: { category: "音響" } })
      assert(items.some((item) => item.title === "卓上スピーカー"), "卓上スピーカーが見つかりません")
    },
  },
}
```

`items.csv` から「卓上スピーカー」の行を消して、`npx sdb build` を実行します。ビルドは次のエラーで止まり、`public/sdb/` には前の索引が残ります。

```text
Error: 卓上スピーカーが見つかりません
```

消した行を戻し、好きな商品を 1 行足して、もう一度ビルドします。ページを読み込み直すと、足した商品を検索できます。

## 8. 公開する

```sh
npm run build
```

索引を作り、検索結果を確かめてから、サイト全体を `dist/` に書き出します。このフォルダを、GitHub Pages や Cloudflare などの静的なホスティングに置きます。`https://<ユーザー名>.github.io/<リポジトリ名>/` のようにドメインの直下でない場所に置くときは、`httpFiles("/")` を `httpFiles("/<リポジトリ名>/")` に変え、ページを `vite build --base=/<リポジトリ名>/` でビルドします。

データを更新するときは、`items.csv` を変えて `npm run build` を実行し、`dist/` を置き直します。

## 次にすること

- 自分の表で試す: データに合う検索は[エンジンを選ぶ](guide/engines.md)、Parquet のファイルや列の型は[設定](reference/config.md)にあります。
- 並べ替え、条件の組み合わせ、SQL を使う: [表を検索する](guide/tables.md)
- アプリをデプロイせずにデータを更新する: [デプロイして切り替える](guide/deploy.md)の手順で、索引をクラウドのストレージに置きます。
- サーバーや Cloudflare Workers から検索する: [アプリから読む](reference/client.md)
