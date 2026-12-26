---
description: Pagefind で、記事を関連の強い順に検索する。日本語の表記の違いにも対応する。
sidebar:
  order: 5
---

# 記事を検索する

記事やお知らせのような文章を、検索語との関連の強い順に検索する方法です。`pagefind()` は、文章を語に分けたインデックスを [Pagefind](https://pagefind.app/) で作ります。`contains()` と `query()` は入力した文字をそのまま含む行を返すので、関連の強さで並べません。

ビルドで使う Pagefind をインストールします。検索に使うファイルはインデックスにコピーされるので、アプリからこのパッケージを読み込む必要はありません。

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

| 設定 | 内容 |
|---|---|
| `fields` | 検索する列。NULL を含まない文字列の列 |
| `filterBy` | 検索するときに `where` で絞り込む列 |
| `select` | 検索結果で返す列。返す列はデプロイ先のファイルに入るので、公開できない列は元データから除く |
| `language` | 文章を語に分ける言語。日本語は `"ja"` か、次の節の `japanese()` |
| `ranking` | 省略できる。結果の並べ方。`{ pageLength: 0.5 }` のように、`termFrequency`、`termSimilarity`、`pageLength`、`termSaturation` を指定する。値は Pagefind に渡す。それぞれの意味は、Pagefind の [ranking の説明](https://pagefind.app/docs/ranking/)を参照 |

`language` が日本語・中国語・タイ語のインデックスでは、検索語も `language` の言語で語に分けます。そのため、ページの `<html lang>` が違っていても、`check.expect` や `sdb benchmark` と同じ結果になります。英語のように空白で区切る言語のインデックスを使うページでは、`<html lang>` に日本語・中国語・タイ語を指定しないでください。`foo-bar` のように記号でつながった語が見つからないことがあります。

## 日本語の表記の違いに対応する

`language: "ja"` は、日本語の文を語に分けます。読みや送り仮名の違いにも対応する場合は、`"ja"` の代わりに `japanese()` を渡します。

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

- 漢字の読みで見つけない場合は `japanese({ readings: false })` と書きます。`こうかい` のようにかなで検索すると、`公開` と `後悔` の両方が見つかるためです。カタカナの語は、`readings: false` でもひらがなで見つかります。
- `aliases` には、記事にある語と、その語を見つけたい別の名前を書きます。逆向きには働きません。上の例では、`クエリア` とだけ書いた記事は `Queria` で見つかりません。別の語の一部には一致しないので、`京都` の別名は `東京都` に付きません。
- `子供` と `子ども` のような漢字とかなの書き分けや、`読んだ` と `読む` のような活用形の違いは、別の表記としてインデックスに追加しません。必要な語は `aliases` に書きます。
- 別の表記はビルド時に求めてインデックスに追加します。辞書はアプリに入りません。インデックスは `"ja"` より大きくなります。
- `sdb.generated.ts` には、規則のバージョンが `"rules":{"japanese":1}` のように入ります。SDB の更新でこのバージョンが変わると、検索結果が変わることがあるので、`sdb build` は止まります。受け入れる場合は `npx sdb build --update` を実行します。
- 検索する文字の正規化の方法が `"ja"` と違います。切り替えるときは、インデックスとアプリを一緒に配布します。

## アプリから検索する

ブラウザは、インデックスと同じ場所から Pagefind のコードを読んで実行します。インデックスは、自分が管理するサーバーから配信してください。インデックスがページと別のオリジンにあるときや、自分で書いた `files` を渡すときは、[`baseURL`](../reference/client.md#渡すもの) も渡します。

```ts
const db = await createClient(search)
const detach = db.articles.search.attach(document.querySelector('input[type="search"]')!)
// 入力後
const hits = await db.articles.search("地図", { limit: 10, where: { kind: "記事" } })
const [article] = await db.articles.byId(hits[0].row.id)
// 画面を破棄するときに detach()
```

- `db.articles.search.attach(input)` で検索欄を渡すと、検索欄に初めてフォーカスが来たときに Pagefind を準備します。渡したときにフォーカスがあれば、すぐに準備します。検索欄を渡さなくても検索できます。
- 語ごとのインデックスを先に読むには、`db.articles.search.preload(q)` を呼びます。呼ばなくても検索できます。
- `where` の絞り込みは、`limit` の件数で切る前に行います。
- 返す列が 1 回で読めるサイズなら、Pagefind の準備と並行して読みます。大きい場合は行の範囲ごとにファイルを分け、上位 `limit` 件に必要なファイルだけを読みます。読んだファイルは同じクライアントで再利用します。

## 検査と比較

設定の `check` から `db.articles.search()` を呼ぶと、ビルド中に Node.js で検索し、結果と読取量を確認できます。ブラウザは必要ありません。書き方は[検索結果を確認する](check.md)にあります。設定の候補ごとの結果と読取量は、[sdb benchmark](benchmark.md) で比較できます。

Pagefind のバージョンか `language` を変えたときは、公開中のインデックスと比較できません。SDB の更新で比較できなくなることもあります。その場合はエラーで知らせるので、最初のビルドだけ `check.compare.reference` を `false` にします。

## 入るもの

- ビルドには、プロジェクトに入っている Pagefind を使います。SDB は 1.6.0 でテストしています。
- デプロイ先には、Pagefind の JavaScript と WebAssembly、インデックス、返す列をまとめた JSON を置きます。
- 以前の SDB で作ったインデックスは、ビルドし直してから使います。

列をコードで宣言する場合は、`static-db-builder/engine/pagefind/client` の `pagefind(articles, { fields: [articles.title], … })` を使います。この場合、検索欄は `db.articles.attach(input)` で渡します。
