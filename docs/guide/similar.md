---
description: Use inverted() to find names that are written slightly differently.
sidebar:
  order: 2
---

# Find similar strings

`inverted("title")` gives you two functions: `terms` looks up terms, and `matches` looks up the rows that contain them. Your app decides which terms to read and how to score the rows. This example picks up to eight of the rarest terms and ranks rows by the total weight of the terms they contain.

```ts
// With similar: inverted("title", { normalize: ["lowercase"] }) in indexes.items of sdb.config.ts
const terms = (await db.items.similar.terms("waterprof speakr"))
  .sort((a, b) => a.df - b.df)
  .slice(0, 8)
const hits = await db.items.similar.matches(terms)
const ranked = hits
  .map((hit) => ({ row: hit.row, score: hit.terms.reduce((sum, term) => sum + term.idf, 0) }))
  .sort((a, b) => b.score - a.score)
```

- `terms(text)` splits the input into terms and returns the ones that are in the index. `df` is the number of documents that contain the term, and `idf` is `ln(number of documents / df)`. Rarer terms have a larger `idf`.
- `matches(terms)` returns the rows that contain any of the terms, as an array of `{ row, terms }`. `terms` lists the given terms that the row contains. Rows with the same values in every column are returned once.
- If you set `filterBy`, you can filter with `matches(terms, { where: { category: "audio" } })`.
- A common term makes `matches` read every row that contains it. Check `df` before you choose the terms.
- `access` describes the size of a typical search and how the client reads. It never changes the results, so larger searches return the same rows.

  | Setting | Description |
  |---|---|
  | `termsPerQuery` | Number of terms looked up in one search. Default: 8 |
  | `unfilteredDf` | Largest `df` of the terms you read without `where`. A term with a larger `df` that is too big for one read is split into files by the value of `filterBy`. Default: 1. Only available with `filterBy` |
  | `readAhead` | `true` makes `terms(text)` start reading the rows of the terms together with the dictionary, so that `matches` needs no further round trip. It applies to a text with at most `termsPerQuery` terms. To read ahead the terms that are split by the value of `filterBy`, pass the filter: `terms(text, { where })`. If no `matches` follows `terms`, the rows are read for nothing. Default: `false` |
