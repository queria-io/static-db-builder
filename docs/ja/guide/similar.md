---
description: inverted() で、表記が少し違う名前を検索する。
sidebar:
  order: 3
---

# 似た文字列を検索する

`inverted("title")` は、語を検索する `terms` と、行を検索する `matches` に分かれています。読む語の選び方と点数の付け方は、アプリのコードに書きます。次の例は、件数の少ない語を 8 つまで選び、一致した語の重みの合計が大きい順に並べます。

```ts
// sdb.config.ts の indexes.items に similar: inverted("title") と書いた場合
const terms = (await db.items.similar.terms("防水スピーカ"))
  .sort((a, b) => a.df - b.df)
  .slice(0, 8)
const hits = await db.items.similar.matches(terms)
const ranked = hits
  .map((hit) => ({ row: hit.row, score: hit.terms.reduce((sum, term) => sum + term.idf, 0) }))
  .sort((a, b) => b.score - a.score)
```

- `terms(text)` は、入力から作った語のうちインデックスにあるものを返します。`df` は語を含む文書の数、`idf` は `ln(全文書数 / df)` です。珍しい語ほど `idf` が大きくなります。
- `matches(terms)` は、渡した語のどれかを含む行を `{ row, terms }` の配列で返します。`terms` は、渡した語のうちその行に一致したものです。全列の値が同じ行は 1 つにまとめます。
- `filterBy` を指定した場合は、`matches(terms, { where: { category: "音響" } })` のように絞り込めます。
- 件数の多い語を渡すと、その語を含む行をすべて読みます。`df` を見て、読む語を選んでください。
- `access` には、よく使う検索のサイズと、クライアントの読み方を書きます。結果は変わらないので、この値を超える検索も同じ行を返します。

  | 設定 | 内容 |
  |---|---|
  | `termsPerQuery` | 1 回の検索で使う語の数。既定は 8 |
  | `unfilteredDf` | `where` を付けずに読む語の、`df` の上限。これより件数が多く、1 回で読むには大きい語は、`filterBy` の値ごとにファイルを分ける。既定は 1。`filterBy` を指定した場合だけ使える |
  | `readAhead` | `true` にすると、`terms(text)` が辞書と一緒に語の行も読み始め、`matches` で往復が増えない。語の数が `termsPerQuery` 以下の入力が対象。`filterBy` の値ごとに分けた語も先に読むには、`terms(text, { where })` のように絞り込みを渡す。`terms` のあとに `matches` を呼ばなければ、読んだ行は無駄になる。既定は `false` |
