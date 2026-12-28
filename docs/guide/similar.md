---
description: Find names that are written slightly differently, the most similar first.
sidebar:
  order: 4
---

# Find similar strings

This guide shows how to find a name even when the user writes it slightly differently, such as "waterprof speakr" for "waterproof speaker". It uses `inverted()`.

`inverted()` splits text into short terms and records them. A search looks for the rows that share terms with the input. The more terms a row shares, the more similar it is.

Write `similar: inverted("title")` in `indexes.items` in the config, and search like this:

```ts
// With similar: inverted("title") in indexes.items of sdb.config.ts
const terms = (await db.items.similar.terms("waterprof speakr"))
  .sort((a, b) => a.df - b.df)
  .slice(0, 8)
const hits = await db.items.similar.matches(terms)
const ranked = hits
  .map((hit) => ({ row: hit.row, score: hit.terms.reduce((sum, term) => sum + term.idf, 0) }))
  .sort((a, b) => b.score - a.score)
```

This code works in the following order.

1. `terms()` splits the input into terms, and returns the ones that are in the data.
2. The code picks up to eight terms, starting with those in the fewest rows.
3. `matches()` returns the rows that contain any of the terms.
4. The code adds up the weights (`idf`) of the shared terms, and sorts by the total. Rare terms weigh more.

Your app decides which terms to use and how to sort.

## Return values

| Function | What it returns |
|---|---|
| `terms(text)` | An array of terms. `df` is the number of rows that contain the term. `idf` is its weight, `ln(number of all rows / df)` |
| `matches(terms)` | An array of `{ row, terms }`. `terms` holds the terms you passed that are in the row. Rows with the same values in every column are returned once |

- If you pass a term that is in many rows, `matches()` reads all of those rows. Look at `df` to choose the terms.
- With `filterBy` in the config, you can filter with `matches(terms, { where: { category: "audio" } })`.

## Tune the speed

Describe how you search in `access`. It does not change the results.

| Setting | Description |
|---|---|
| `termsPerQuery` | Number of terms in one search. Default: 8 |
| `readAhead` | With `true`, `terms(text)` also starts to read the rows, so `matches()` waits less. It works when there are at most `termsPerQuery` terms. If you call `terms()` without `matches()`, the rows are read for nothing. Default: `false` |
| `unfilteredDf` | Largest `df` of the terms that you search without `where`. A term with a larger `df` that is too big for one read is split into files by the value of `filterBy`. Default: 1. Only available with `filterBy` |

When you use `readAhead` together with `filterBy`, pass the filter too, as in `terms(text, { where })`. The files split by the value of `filterBy` are then also read early.
