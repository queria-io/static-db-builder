---
description: 文字 n-gram と IDF スコアリングを使って、表記ゆれやタイポのある短い文字列を検索する方法。
sidebar:
  order: 5
---

# あいまい検索

「防水スピーカ」のように表記が少し違ったりタイポが含まれていたりしても、「防水スピーカー」をヒットさせる方法を説明します。検索関数 `inverted()` を使います。

`inverted()` はデフォルトで文字列を正規化し（`normalize: ["nfkc", "lowercase"]`）、2 文字ずつの bigram（`tokenize: "bigram"`、3 文字 n-gram にする場合は `"trigram"`）に分割して、各トークンの出現行数（`df`）を含む辞書を構築します。入力の全トークン一致を要求する `contains()` や長文記事向けの `pagefind()` と異なり、`inverted()` ではクエリに使うトークンの選別とスコアリングをアプリ側で自由に実装できます。

まず `sdb.config.ts` に `inverted()` の検索インデックスを定義します。

```ts
// sdb.config.ts
import { inverted } from "static-db-builder/engine/parquet"

indexes: {
  items: {
    similar: inverted("title"),
  },
}
```

アプリからは `terms()` でトークン情報を取得し、出現行数の少ないトークンを選んで `matches()` で候補行を取得します。

```ts
const terms = (await db.items.similar.terms("防水スピーカ"))
  .filter((term) => term.df <= 500)
  .sort((a, b) => a.df - b.df)
  .slice(0, 8)
const hits = await db.items.similar.matches(terms)
const ranked = hits
  .map((hit) => ({ row: hit.row, score: hit.terms.reduce((sum, term) => sum + term.idf, 0) }))
  .sort((a, b) => b.score - a.score)
```

処理の流れは次のとおりです。

1. `terms()` が入力を正規化・トークン化し、インデックスに存在する n-gram とそれぞれの `df`・`idf` を返します。
2. `df` の上限で絞り込み、出現行数が少ない順に最大 8 個（`.slice(0, 8)`）を選ぶことで、大量の行にヒットする頻出トークンの読み取りを避けつつ、十分な識別力を保ちます。
3. `matches()` が、選んだトークンのいずれかを含む候補行を取得します。
4. 一致したトークンの重み（`idf`）を合計して降順に並べると、希少なトークンを多く共有する行ほど上位になります。

トークンの選別やスコアリングはアプリ側のコードで記述するため、編集距離での再ランク付けや前方一致の加点なども自由に組み込めます。

## 返り値

| メソッド | 返り値 |
|---|---|
| `terms(text)` | トークンオブジェクトの配列。`df` はそのトークンを含む行数、`idf` は重み `ln(全行数 / df)` |
| `matches(terms)` | `{ row, terms }` の配列。`terms` には渡したトークンのうちその行に含まれていたものが入る。全列が同じ重複行は 1 つにまとめられる |

- `df` が大きいトークンをそのまま `matches()` に渡すと大量の行を読み込むことになります。`df` の上限やトークン数の上限を設けて読み取りデータ量を制御してください。
- インデックスに `filterBy` を指定している場合は、`matches(terms, { where: { category: "音響" } })` のように絞り込めます。

## 読み取り速度のチューニング

`inverted()` の `access` オプションにアプリ側のクエリ傾向を指定すると、検索結果を変えずに読み取り回数や読み取りデータ量を最適化できます。

```ts
similar: inverted("title", {
  filterBy: "category",
  access: { termsPerQuery: 8, readAhead: true, unfilteredDf: 100 },
})
```

- `termsPerQuery`（既定値 `8`）: 1 回のクエリで `matches()` に渡すトークン数の目安。
- `readAhead`（既定値 `false`）: `true` にすると、一致したトークン数が `termsPerQuery` 以下の場合に `terms(text)` が候補行も並列で先読みし、`matches()` の待ち時間を短縮します。`filterBy` と併用する場合は `terms(text, { where })` のように絞り込み条件も渡してください。
- `unfilteredDf`（既定値 `1`、`filterBy` 指定時のみ）: `where` なしで検索するトークンの `df` 上限。これを超える頻出トークンは `filterBy` の値ごとにファイル分割され、絞り込み時の読み取りデータ量を削減します。

`tokenize`・`normalize`・`layout` を含む全オプションは[検索関数](../reference/search.md)を参照してください。
