---
description: Search articles and announcements with the most relevant results first, including Japanese spelling variants.
sidebar:
  order: 2
---

# Full-text search

This guide shows how to search long text, such as blog posts and announcements, and show the most relevant results first. It uses `pagefind()`, which runs the full-text search library [Pagefind](https://pagefind.app/).

## Build the index

Install Pagefind, and write `pagefind()` in the config.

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
    fields: ["title", "body"],  // columns to search
    filterBy: ["kind"],         // columns to filter with where
    select: ["id", "title"],    // columns to return
    language: "en",
  }),
} }
```

To keep a column private, remove it from the source data, or leave it out of the top-level [`select`](../reference/config.md) of the config. If you only leave it out of `select` in `pagefind()`, it is still in the files of other searches such as `byId`.

| Setting | Description |
|---|---|
| `fields` | Columns to search. They must be text columns without empty (NULL) values |
| `select` | Columns to include in the results |
| `filterBy` | Columns to filter with `where` when you search |
| `language` | Language of the text. For Japanese, use `"ja"` or [`japanese()`](#match-japanese-spelling-variants) |
| `ranking` | Adjusts the order of the results. Optional. Takes `termFrequency`, `termSimilarity`, `pageLength`, and `termSaturation`, as in `{ pageLength: 0.5 }`. The [Pagefind docs](https://pagefind.app/docs/ranking/) explain them |

## Search from your app

```ts
const db = await createClient(search)
const detach = db.articles.search.attach(document.querySelector('input[type="search"]')!)
// After the user types
const hits = await db.articles.search("map", { limit: 10, where: { kind: "article" } })
const [article] = await db.articles.byId(hits[0].row.id)
// Call detach() when you remove the page
```

`hits` holds the results, the most relevant first. `hit.row` has the columns in `select`. With `where`, you get up to `limit` results among the rows that match the filter.

Pass the search box to `attach()`. Preparation starts when the user selects the box, so the first search is faster. Call `detach()` when you remove the page. If you know the words in advance, `db.articles.search.preload(q)` reads their data early. Both are optional.

The browser runs the Pagefind program that is stored with the index, so put the index on a server you control. If the index is on another domain than the page, or if you write `files` yourself, also pass [`baseURL`](../reference/client.md#options).

## Match Japanese spelling variants

To find words that are spelled differently, such as `取り扱い` and `取扱い`, use `japanese()` instead of `"ja"`.

```sh
npm install -D kuromojin
```

```ts
import { japanese } from "static-db-builder/engine/pagefind/japanese"

search: pagefind({
  fields: ["title", "body"],
  select: ["id", "title"],
  language: japanese({
    aliases: { "Queria": ["クエリア"] },  // optional
  }),
})
```

| In the article | Found by |
|---|---|
| `ＡＰＩ` | `API`, `api` |
| `取り扱い` | `取扱い`, `とりあつかい` |
| `サーバー` | `さーばー` |
| `Queria` (in `aliases`) | `クエリア`, `くえりあ` |

In `aliases`, write a word that appears in the articles and the other names that should find it.

- It works in one direction, from the word in the article to its other names. In this example, a search for `Queria` does not find an article that only says `クエリア`.
- It does not apply to part of a word. An alias of `京都` does not apply to `東京都`.
- Differences such as `子供` and `子ども`, or `読んだ` and `読む`, are not handled automatically. Add the words you need to `aliases`.

Words are also found by the reading of their kanji, so `こうかい` finds both `公開` and `後悔`. To turn this off, write `japanese({ readings: false })`.

The index is larger than with `"ja"`. SDB finds the variants during the build, so your app does not include a dictionary.

When you switch between `"ja"` and `japanese()`, publish the index and the app together. They convert the search text in different ways.

## Check the results

If you write the results you expect in `check` in the config, every build checks them. No browser is needed. See [Testing search results](check.md).

To see what changes when you search other columns or change the ranking, use [`sdb benchmark`](benchmark.md).

## Notes on updates

- When an update of SDB changes the conversion rules for Japanese, `sdb build` stops, because the results may change. To accept the change, run `npx sdb build --update`. The version of the rules is in `sdb.generated.ts`, as in `"rules":{"japanese":1}`.
- After you change the version of Pagefind or `language`, SDB cannot [compare with the previous index](check.md#compare-with-an-index-that-you-choose), and the build reports an error. An update of SDB can also cause this. Set `check.compare.reference` to `false` for that one build.
- SDB is tested with Pagefind 1.6.0.

## Details

- With an index in Japanese, Chinese, or Thai, the search text is split into words in `language`, whatever `<html lang>` says on the page.
- On a page that uses an index in a language that puts spaces between words, such as English, do not set `<html lang>` to Japanese, Chinese, or Thai. Words joined by symbols, such as `foo-bar`, may not be found.
- Hiragana finds katakana words even with `japanese({ readings: false })`.
- When the columns in `select` are large, the rows are split into several files, and only the files for the results you show are read.
- If you [declare columns in code](../reference/internals.md#declare-columns-in-code), use `pagefind(articles, { fields: [articles.title], … })` from `static-db-builder/engine/pagefind/client`. Pass the search box to `db.articles.attach(input)`.
