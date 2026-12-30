---
description: 記事やお知らせを関連度順に全文検索し、日本語の表記ゆれにも対応する方法。
sidebar:
  order: 3
---

# 全文検索

ブログ記事やお知らせなどの長文テキストを対象に、関連度順の全文検索インデックスを構築する方法を説明します。検索関数 `pagefind()` を使い、内部で全文検索ライブラリの [Pagefind](https://pagefind.app/) を実行します。

## インデックスを構築する

Pagefind をインストールし、`sdb.config.ts` に `pagefind()` の検索インデックスを追加します。

```sh
npm install -D pagefind@1.6.0
```

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/parquet"
import { pagefind } from "static-db-builder/engine/pagefind"

indexes: {
  articles: {
    byId: exact("id"),
    search: pagefind({
      fields: ["title", "body"], // 全文検索の対象にする列
      filterBy: ["kind"],        // where で絞り込む列
      select: ["id", "title"],   // 検索結果に含める列
      language: "ja",
    }),
  },
}
```

公開したインデックスは誰でもダウンロードできます。非公開にしたい列は元データから除外するか、`sdb.config.ts` のトップレベル [`select`](../reference/config.md) に公開する列だけを列挙してください。`pagefind()` 側の `select` から外しただけでは、`byId` など他の検索インデックスには含まれたままになります。

| オプション | 内容 |
|---|---|
| `fields` | 検索対象にする列。`null` を含まない文字列型の列を指定する |
| `select` | 検索結果の各 `hit.row` に含める列 |
| `filterBy` | クエリ時に `where` で絞り込みに使う列 |
| `language` | テキストの言語。日本語では `"ja"` または [`japanese()`](#日本語の表記の違いに対応する) を指定する |
| `ranking` | 関連度のスコアリング調整（省略可）。`{ pageLength: 0.5 }` のように `termFrequency`、`termSimilarity`、`pageLength`、`termSaturation` を指定する。詳細は [Pagefind のランキング設定](https://pagefind.app/docs/ranking/)を参照 |

## アプリからクエリを実行する

```ts
const db = await createClient(search)
const detach = db.articles.search.attach(document.querySelector('input[type="search"]')!)
// ユーザーの入力後にクエリを実行
const hits = await db.articles.search("地図", { limit: 10, where: { kind: "記事" } })
const [article] = await db.articles.byId(hits[0].row.id)
// コンポーネントの破棄時やページ離脱時に detach() を呼ぶ
```

`hits` には関連度が高い順に結果が並び、各要素の `hit.row` に `select` で指定した列が入ります。`where` を指定した場合、絞り込み後の結果から `limit` 件が返されます。

事前読み込み用のヘルパーはいずれも省略可能です。
- `attach()` に検索入力欄を渡すと、ユーザーが入力欄にフォーカスした時点で Pagefind の初期化が始まり、初回クエリの待ち時間を短縮できます。コンポーネントの破棄時やページを離れるときに、返り値の `detach()` を呼び出してください。
- 検索される語があらかじめ分かっている場合は、`db.articles.search.preload(q)` で事前にデータを読み込んでおけます。

ブラウザはインデックスと一緒に配信される Pagefind のスクリプトを実行するため、インデックスは自身が管理する配信先に配置してください。ページと別ドメインから配信する場合や、`files` ローダーを自前で渡す場合は、`createClient()` に [`baseURL`](../reference/client.md#オプション) も指定します。

## 日本語の表記の違いに対応する

「取り扱い」と「取扱い」のような表記ゆれを吸収するには、`"ja"` の代わりに `japanese()` を使います。

```sh
npm install -D kuromojin
```

```ts
import { japanese } from "static-db-builder/engine/pagefind/japanese"

search: pagefind({
  fields: ["title", "body"],
  select: ["id", "title"],
  language: japanese({
    aliases: { "Queria": ["クエリア"] }, // 省略可
  }),
})
```

| 記事内の表記 | ヒットするクエリ |
|---|---|
| `ＡＰＩ` | `API`、`api` |
| `取り扱い` | `取扱い`、`とりあつかい` |
| `サーバー` | `さーばー` |
| `Queria`（`aliases` で指定） | `クエリア`、`くえりあ` |

`aliases` には、記事本文に現れる語と、それをヒットさせたい別表記の配列を指定します。

- 記事内の語から別表記への一方向のみ有効です。上の例では「クエリア」としか書かれていない記事は `Queria` ではヒットしません。
- 語全体に対する一致に適用され、部分文字列には働きません（「京都」の別名は「東京都」には適用されません）。
- 「子供」と「子ども」や、「読んだ」と「読む」のような活用の違いは自動展開されないため、必要に応じて `aliases` に追加してください。

漢字の読みでもヒットするため、「こうかい」と入力すると「公開」と「後悔」の両方が見つかります。読みでの展開を無効にするには `japanese({ readings: false })` を指定します。

表記ゆれの展開はビルド時に行うため、アプリ本体に辞書を含める必要はありません（ただし生成されるインデックスサイズは `"ja"` より大きくなります）。`"ja"` と `japanese()` を切り替えるときは、クエリ文字列の正規化方法が変わるため、インデックスとアプリを同時にデプロイしてください。

## 検索結果のテストとベンチマーク

期待する検索結果を設定の `check` に記述しておくと、ブラウザなしでビルドのたびに自動検証できます。詳しくは[検索結果のテスト](check.md)を参照してください。

対象列や `ranking` パラメータを変更した際の差分を比較するには、[`sdb benchmark`](benchmark.md) を使ってください。

## 注意点

- **日本語変換ルールの更新**: SDB のアップデートで日本語の正規化ルールが変わった場合、検索結果が変化し得るため `sdb build` がエラーになります。変更を反映するには `npx sdb build --update` を実行してください。
- **エンジン変更時の比較エラー**: Pagefind のバージョンや `language`、SDB 自体の更新により、[前のインデックスとの比較](check.md#指定したインデックスと比較する)ができずビルドエラーになることがあります。そのビルドに限り `check.compare.reference` を `false` に設定してください。
- **ページの `<html lang>` 属性**: 英語など空白区切りの言語インデックスを使うページで `<html lang>` に日本語・中国語・タイ語を指定すると、`foo-bar` のように記号でつながった語がヒットしないことがあります。
- **コードでの列宣言**: 列を[コードで宣言する](../reference/internals.md#コードで列を宣言する)場合は、`static-db-builder/engine/pagefind/client` の `pagefind(articles, { fields: [articles.title], … })` を使い、検索入力欄は `db.articles.attach(input)` に渡します。
