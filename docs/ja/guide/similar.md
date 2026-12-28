---
description: 表記が少し違う名前を、似ている順に検索する方法。
sidebar:
  order: 4
---

# 似た文字列を検索する

「防水スピーカ」と入力しても「防水スピーカー」が見つかるようにする方法を説明します。`inverted()` を使います。

`inverted()` は、文字列を短い語に分けて記録します。検索では、入力した文字列と共通の語を持つ行を探します。共通の語が多い行ほど、入力に似ています。

設定の `indexes.items` に `similar: inverted("title")` と書き、アプリで次のように検索します。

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

このコードは、次の順に動きます。

1. `terms()` が、入力を語に分け、データにある語だけを返します。
2. 含む行が少ない語から順に、8 個までを選びます。
3. `matches()` が、選んだ語のどれかを含む行を返します。
4. 共通の語の重み（`idf`）を合計し、大きい順に並べます。珍しい語ほど重みが大きくなります。

どの語を使い、どう並べるかは、アプリのコードで変えられます。

## 返る値

| 関数 | 返すもの |
|---|---|
| `terms(text)` | 語の配列。`df` は、その語を含む行の数。`idf` は語の重みで、`ln(全体の行の数 / df)` |
| `matches(terms)` | `{ row, terms }` の配列。`terms` は、渡した語のうち、その行に含まれるもの。すべての列の値が同じ行は 1 つにまとめる |

- 多くの行に含まれる語を `matches()` に渡すと、その行をすべて読みます。`df` を見て、使う語を選んでください。
- 設定に `filterBy` を書くと、`matches(terms, { where: { category: "音響" } })` のように絞り込めます。

## 速さを調整する

`access` に、検索のしかたを書きます。検索結果は変わりません。

| 設定 | 内容 |
|---|---|
| `termsPerQuery` | 1 回の検索で使う語の数。既定は 8 |
| `readAhead` | `true` にすると、`terms(text)` を呼んだときに行も読み始めるので、`matches()` の待ち時間が減る。語の数が `termsPerQuery` 以下のときに働く。`terms()` だけを呼んで `matches()` を呼ばないと、読んだ行が無駄になる。既定は `false` |
| `unfilteredDf` | `where` を付けずに検索する語の、`df` の上限。これより `df` が大きく、1 回で読めない語は、`filterBy` の値ごとにファイルを分ける。既定は 1。`filterBy` があるときだけ使える |

`readAhead` と `filterBy` を一緒に使うときは、`terms(text, { where })` のように絞り込みも渡してください。`filterBy` の値ごとに分けたファイルも、先に読み始めます。
