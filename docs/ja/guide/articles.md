---
description: 記事やお知らせを、検索語との関連が強い順に検索する。日本語の表記の違いにも対応する。
sidebar:
  order: 2
---

# 記事を検索する

ブログの記事やお知らせのような長い文章を検索し、検索語との関連が強い順に表示する方法を説明します。`pagefind()` を使います。内部では、全文検索のライブラリ [Pagefind](https://pagefind.app/) が動きます。

## インデックスを作る

Pagefind をインストールし、設定に `pagefind()` を書きます。

```sh
npm install -D pagefind@1.6.0
```

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/parquet"
import { pagefind } from "static-db-builder/engine/pagefind"

indexes: { articles: {
  byId: exact("id"),
  search: pagefind({
    fields: ["title", "body"],  // 検索する列
    filterBy: ["kind"],         // where で絞り込む列
    select: ["id", "title"],    // 返す列
    language: "ja",
  }),
} }
```

公開しない列は、元データから除くか、設定の直下の [`select`](../reference/config.md) から外してください。`pagefind()` の `select` から外しても、`byId` などのほかの検索のファイルには入ります。

| 設定 | 内容 |
|---|---|
| `fields` | 検索する列。空欄（NULL）のない、文字列の列を書く |
| `select` | 検索結果に含める列 |
| `filterBy` | 検索するときに `where` で絞り込む列 |
| `language` | 文章の言語。日本語は `"ja"` か、[`japanese()`](#日本語の表記の違いに対応する) |
| `ranking` | 結果の並べ方を調整する。省略できる。`{ pageLength: 0.5 }` のように、`termFrequency`、`termSimilarity`、`pageLength`、`termSaturation` を指定する。意味は [Pagefind の説明](https://pagefind.app/docs/ranking/)にある |

## アプリから検索する

```ts
const db = await createClient(search)
const detach = db.articles.search.attach(document.querySelector('input[type="search"]')!)
// 入力後
const hits = await db.articles.search("地図", { limit: 10, where: { kind: "記事" } })
const [article] = await db.articles.byId(hits[0].row.id)
// 画面を破棄するときに detach()
```

`hits` は、関連が強い順に並んだ結果です。`hit.row` に、`select` で指定した列が入っています。`where` を付けると、絞り込んだ中から `limit` の件数を返します。

`attach()` には検索欄を渡します。利用者が検索欄を選んだときに準備を始めるので、最初の検索が速くなります。画面を閉じるときに `detach()` を呼びます。検索する語が先に分かっているときは、`db.articles.search.preload(q)` でその語のデータを読んでおけます。どちらも省略できます。

ブラウザは、インデックスと一緒に置いた Pagefind のプログラムを実行します。インデックスは、自分が管理するサーバーに置いてください。ページと別のドメインに置くときや、`files` を自分で書くときは、[`baseURL`](../reference/client.md#渡すもの) も渡します。

## 日本語の表記の違いに対応する

「取り扱い」と「取扱い」のような表記の違いがあっても見つかるようにするには、`"ja"` の代わりに `japanese()` を使います。

```sh
npm install -D kuromojin
```

```ts
import { japanese } from "static-db-builder/engine/pagefind/japanese"

search: pagefind({
  fields: ["title", "body"],
  select: ["id", "title"],
  language: japanese({
    aliases: { "Queria": ["クエリア"] },  // 省略できる
  }),
})
```

| 記事の表記 | 見つかる検索語 |
|---|---|
| `ＡＰＩ` | `API`、`api` |
| `取り扱い` | `取扱い`、`とりあつかい` |
| `サーバー` | `さーばー` |
| `Queria`（`aliases` に書いた語） | `クエリア`、`くえりあ` |

`aliases` には、記事に出てくる語と、その語を見つけたい別の名前を書きます。

- 記事にある語から別の名前への一方向だけに働きます。上の例では、「クエリア」とだけ書いた記事は、`Queria` で検索しても見つかりません。
- 語の一部には働きません。「京都」の別名は、「東京都」には付きません。
- 「子供」と「子ども」、「読んだ」と「読む」のような違いには、自動では対応しません。必要な語を `aliases` に書いてください。

漢字の読みでも見つかるので、「こうかい」と検索すると「公開」と「後悔」の両方が見つかります。読みを使わないときは、`japanese({ readings: false })` と書きます。

インデックスは `"ja"` より大きくなります。表記の違いはビルドのときに調べるので、アプリに辞書は入りません。

`"ja"` と `japanese()` を切り替えたときは、インデックスとアプリを一緒に公開してください。検索する文字の変換方法が違うためです。

## 検索結果を確認する

期待する検索結果を設定の `check` に書くと、ビルドのたびに確認できます。ブラウザは必要ありません。[検索結果を確認する](check.md)

検索する列や並べ方を変えたときの違いは、[`sdb benchmark`](benchmark.md) で比較できます。

## 更新するときの注意

- SDB の更新で日本語の変換規則が変わると、`sdb build` が止まります。検索結果が変わることがあるためです。問題がなければ、`npx sdb build --update` を実行します。規則のバージョンは、`sdb.generated.ts` に `"rules":{"japanese":1}` のように記録されています。
- Pagefind のバージョンや `language` を変えると、[前のインデックスとの比較](check.md#指定したインデックスと比較する)ができなくなり、ビルドがエラーになります。SDB の更新でも起きることがあります。そのときのビルドだけ、`check.compare.reference` を `false` にします。
- SDB は Pagefind 1.6.0 でテストしています。

## 細かい動作

- 日本語、中国語、タイ語のインデックスでは、ページの `<html lang>` に関係なく、検索語を `language` の言語で語に分けます。
- 英語のように語を空白で区切る言語のインデックスを使うページでは、`<html lang>` を日本語、中国語、タイ語にしないでください。`foo-bar` のように記号でつながった語が見つからないことがあります。
- `japanese({ readings: false })` でも、カタカナの語はひらがなで見つかります。
- `select` の列が大きいときは、行を複数のファイルに分け、表示する件数に必要なファイルだけを読みます。
- 列を[コードで宣言する](../reference/internals.md#コードで列を宣言する)ときは、`static-db-builder/engine/pagefind/client` の `pagefind(articles, { fields: [articles.title], … })` を使います。検索欄は `db.articles.attach(input)` に渡します。
