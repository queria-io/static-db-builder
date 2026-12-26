---
description: Use Pagefind to find articles by relevance, including Japanese spelling variants.
sidebar:
  order: 5
---

# Search articles

This guide shows how to search text such as articles and announcements and get the most relevant results first. `pagefind()` splits text into words and builds the index with [Pagefind](https://pagefind.app/). `contains()` and `query()` return the rows that contain the exact input, and do not rank them.

Install Pagefind, which SDB uses at build time. The files that search are copied into the index, so your app does not import the package.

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

| Setting | Description |
|---|---|
| `fields` | Columns to search. They must be text columns without NULL |
| `filterBy` | Columns you can filter with `where` when you search |
| `select` | Columns to return. They are written to the files on the host, so remove private columns from the source data |
| `language` | Language used to split text into words. For Japanese, use `"ja"` or `japanese()`, described below |
| `ranking` | Optional. How results are ordered. Takes `termFrequency`, `termSimilarity`, `pageLength`, and `termSaturation`, as in `{ pageLength: 0.5 }`. They are passed to Pagefind, whose documentation on [ranking](https://pagefind.app/docs/ranking/) describes each one |

When `language` is Japanese, Chinese, or Thai, search input is also split in that language. The results are therefore the same as in `check.expect` and `sdb benchmark`, even if `<html lang>` on the page is different. On a page that uses an index in a language that separates words with spaces, such as English, do not set `<html lang>` to Japanese, Chinese, or Thai. Words joined by symbols, such as `foo-bar`, may not be found.

## Match Japanese spelling variants

`language: "ja"` splits Japanese text into words. To also match by reading and by different okurigana, pass `japanese()` instead of `"ja"`.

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

- To stop matching kanji by reading, write `japanese({ readings: false })`. With readings, a kana search such as `こうかい` finds both `公開` and `後悔`. Katakana words are found by hiragana even with `readings: false`.
- In `aliases`, write a word in the articles and the other names that should find it. It does not work in reverse: in the example above, an article that only says `クエリア` is not found by `Queria`. Aliases do not match part of another word, so an alias of `京都` does not apply to `東京都`.
- Choices between kanji and kana, such as `子供` and `子ども`, and inflected forms, such as `読んだ` and `読む`, are not added as variants. Add the ones you need to `aliases`.
- SDB finds the variants at build time and adds them to the index. The dictionary is not included in your app. The index is larger than with `"ja"`.
- `sdb.generated.ts` records the version of the rules, as in `"rules":{"japanese":1}`. When an SDB update changes this version, search results may change, so `sdb build` stops. To accept the change, run `npx sdb build --update`.
- Characters are normalized differently from `"ja"`. When you switch between them, release the index and the app together.

## Search from your app

The browser loads and runs the Pagefind code from the same place as the index, so serve the index from a host you control. If the index is on another origin, or you pass your own `files` function, also pass [`baseURL`](../reference/client.md#options).

```ts
const db = await createClient(search)
const detach = db.articles.search.attach(document.querySelector('input[type="search"]')!)
// After the user types
const hits = await db.articles.search("map", { limit: 10, where: { kind: "article" } })
const [article] = await db.articles.byId(hits[0].row.id)
// Call detach() when you remove the page
```

- Pass a search box to `db.articles.search.attach(input)` to prepare Pagefind when the box first receives focus. If it already has focus, preparation starts right away. Searching works without this call.
- Call `db.articles.search.preload(q)` to load the index of the words early. Searching works without this call.
- `where` is applied before the results are cut to `limit`.
- If the returned columns are small enough for one read, they are loaded while Pagefind is being prepared. If not, they are split into files by row range, and only the files needed for the top `limit` results are read. The client reuses the files it has read.

## Check and compare

When `check` in the config calls `db.articles.search()`, the search runs in Node.js during the build, and you can check the results and the amount read. No browser is needed. See [Check search results](check.md). To compare the results and the amount read for different settings, use [`sdb benchmark`](benchmark.md).

After you change the Pagefind version or `language`, the new index cannot be compared with the published one. An SDB update can also cause this. The build then reports an error. Set `check.compare.reference` to `false` for that one build.

## What is included

- The build uses the version of Pagefind in your project. SDB is tested with 1.6.0.
- The host stores the Pagefind JavaScript and WebAssembly, the index, and JSON files with the returned columns.
- Rebuild indexes made with an earlier version of SDB before using them.

If you declare columns in code, use `pagefind(articles, { fields: [articles.title], … })` from `static-db-builder/engine/pagefind/client`. In that case, pass the search box to `db.articles.attach(input)`.
