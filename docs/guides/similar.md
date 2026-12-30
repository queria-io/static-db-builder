---
description: Typo-tolerant and fuzzy matching over short strings using character n-grams and IDF scoring.
sidebar:
  order: 5
---

# Fuzzy search

This guide shows how to match names even with typos or slight spelling differences—such as `"waterprof speakr"` matching `"waterproof speaker"`—using `inverted()`.

By default, `inverted()` normalizes text (`normalize: ["nfkc", "lowercase"]`), splits it into 2-character bigrams (`tokenize: "bigram"`, or `"trigram"` for 3-character n-grams), and builds a term dictionary recording each token's document frequency (`df`). Unlike `contains()` (which requires every n-gram in the query to match) or `pagefind()` (designed for full-text articles), `inverted()` lets your app select which tokens to query and score candidates however you like.

Add an `inverted()` index to `sdb.config.ts`:

```ts
// sdb.config.ts
import { inverted } from "static-db-builder/engine/parquet"

indexes: {
  items: {
    similar: inverted("title"),
  },
}
```

Then query in two steps—first look up matching tokens with `terms()`, pick the rarest ones, and fetch matching rows with `matches()`:

```ts
const terms = (await db.items.similar.terms("waterprof speakr"))
  .filter((term) => term.df <= 500)
  .sort((a, b) => a.df - b.df)
  .slice(0, 8)
const hits = await db.items.similar.matches(terms)
const ranked = hits
  .map((hit) => ({ row: hit.row, score: hit.terms.reduce((sum, term) => sum + term.idf, 0) }))
  .sort((a, b) => b.score - a.score)
```

How this pipeline works:

1. `terms()` normalizes and tokenizes the input, returning only n-grams present in the index along with their `df` and `idf`.
2. Filtering by `df` and taking the rarest 8 tokens (`.slice(0, 8)`) avoids fetching overly common n-grams that would pull in thousands of rows, while keeping enough discriminating tokens for accurate ranking.
3. `matches()` fetches all rows containing any of the selected tokens.
4. Summing each matched token's `idf` weight ranks rows that share rarer tokens higher.

Because token selection and scoring live in your application code, you can customize ranking (for example, adding edit distance or boosting prefix matches).

## Return values

| Method | Return value |
|---|---|
| `terms(text)` | Array of token objects. `df` is the number of rows containing the token; `idf` is its weight, `ln(total rows / df)` |
| `matches(terms)` | Array of `{ row, terms }`, where `terms` lists the subset of passed tokens found in that row. Identical duplicate rows are deduplicated |

- Passing a high-`df` token to `matches()` reads all rows containing that token. Always inspect `df` (or cap the token count) to keep reads bounded.
- When `filterBy` is configured on the index, filter candidate rows with `matches(terms, { where: { category: "audio" } })`.

## Performance tuning

You can hint your query pattern in the `access` option of `inverted()` without changing query results:

```ts
similar: inverted("title", {
  filterBy: "category",
  access: { termsPerQuery: 8, readAhead: true, unfilteredDf: 100 },
})
```

- `termsPerQuery` (default `8`): expected number of tokens passed to `matches()`.
- `readAhead` (default `false`): when `true`, `terms(text)` prefetches posting rows in parallel if at most `termsPerQuery` tokens match, reducing `matches()` latency. When combined with `filterBy`, pass `where` to `terms(text, { where })` as well.
- `unfilteredDf` (default `1`, requires `filterBy`): maximum `df` queried without `where`; higher-`df` tokens are sharded by `filterBy` value to reduce read volume.

See [Search functions](../reference/search.md) for all `inverted()` options, including `tokenize`, `normalize`, and `layout`.
