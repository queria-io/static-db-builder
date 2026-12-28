---
description: Build a page that searches museum artworks, from an empty folder to a site you can publish.
sidebar:
  order: 2
---

# Getting started

In this tutorial, you build a page that searches museum artworks by title, and get it ready to publish. You do not need a database or an API server.

![The finished page: a search box with LAMP, a department menu, and three matching artworks with their artists](getting-started.png)

You start with six artworks. Once the page works, you switch to 160,000 artworks without changing the page.

Install Node.js 22.18 or later before you start.

## 1. Create a project

```sh
npx static-db-builder init art-search
cd art-search
npm install
npm run dev
```

Open the address it prints, which is usually `http://localhost:5173`, and type `LAMP`. Three artworks appear. If you choose Painting & Sculpture, one is left.

## 2. Look at the config

The project has these files.

| File | What it is |
|---|---|
| `artworks.csv` | The data. Six artworks |
| `sdb.config.ts` | Where the data is, and which searches you want |
| `src/search.ts` | Calls the search |
| `index.html`, `src/main.ts` | The page: the search box, the department menu, and the results |

The six artworks are from the [collection data](https://github.com/MuseumofModernArt/collection) that The Museum of Modern Art (MoMA) in New York publishes under [CC0](https://creativecommons.org/publicdomain/zero/1.0/) ([DOI](https://doi.org/10.5281/zenodo.25529495)).

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"

export default {
  source: csv("./artworks.csv"),
  indexes: {
    artworks: {
      byId: exact("id"),
      search: contains("title", { filterBy: "department" }),
    },
  },
}
```

List the searches you want in `indexes`. This config makes two searches for the table `artworks`. The table is named after the CSV file.

- `byId` returns the artwork with the same `id`.
- `search` returns the artworks whose title contains the search text. You can also filter by `department`, because it is in `filterBy`. Upper and lower case are treated as the same.

`byId` and `search` are names you choose.

`src/search.ts` calls `search` by its name in the config. `contains` needs at least two characters, so the code does not search for a single one.

```ts
// src/search.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, { limit: 20, ...(department && { where: { department } }) })
```

## 3. Change the data

Add a line to `artworks.csv`.

```csv
1,Paper Lamp,Your Name,Architecture & Design
```

Build the search files again, reload the page, and search for `lamp`. The new line appears.

```sh
npx sdb build
```

To use your own CSV, put it in the project, and change `source`, the table name, and the column names in `sdb.config.ts`. Then change the names in `src/search.ts` and `src/main.ts` to match.

Watch for columns that must stay private. By default, every column of the CSV is published. To publish only some of them, add a list to the config, such as `select: { artworks: ["id", "title", "artist", "department"] }`.

`npx sdb build` creates these files. `npm run dev` and `npm run build` also run it.

- `public/sdb/`: the search files. Together they are called the index. You publish them with the page.
- `src/sdb.generated.ts`: the code that your page uses to call the searches. Commit it to Git.
- `.sdb/`: a copy of the source data for the build. Keep it out of Git, and do not publish it.

## 4. Search from Node.js

You can also search without a browser. This is useful for checking a result. Delete the line you added, run `npx sdb build`, and create `try.ts`.

```ts
// try.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

const files = (path: string) =>
  readFile(`public/${path}`).then((data) => new Uint8Array(data).buffer, () => null)
const db = await createClient(search, { files })

const all = await db.artworks.search("lamp")
const sculptures = await db.artworks.search("lamp", { where: { department: "Painting & Sculpture" } })

console.log(all.map((artwork) => artwork.title))
console.log(sculptures.map((artwork) => artwork.title))
console.log(await db.artworks.byId(79802))
```

`files` is a function that reads a file from your disk. You do not need it in a browser.

```sh
node try.ts
```

```text
[ 'Anywhere Lamp', 'Ceiling Lamp', 'Cat Lamp' ]
[ 'Cat Lamp' ]
[
  {
    id: 79802,
    title: 'The Starry Night',
    artist: 'Vincent van Gogh',
    department: 'Painting & Sculpture'
  }
]
```

A search always returns an array. The array is empty when nothing matches.

## 5. Publish

```sh
npm run build
```

The page and the index are now in `dist/`. Upload this folder to static hosting such as GitHub Pages or Cloudflare.

If the address of your site has a path, as in `https://<user>.github.io/<repository>/`, change two things:

- In `src/search.ts`, write `createClient(search, { from: import.meta.env.BASE_URL })`. Vite replaces `import.meta.env.BASE_URL` with the path of the site.
- In `package.json`, change `vite build` to `vite build --base=/<repository>/`.

To update the data, edit the CSV, run `npm run build` again, and upload `dist/` again.

Your search page is complete. In the next two steps, you add a test for the search results, and switch to 160,000 artworks.

## 6. Test the search results

When you change the config or the data, the results of a search can change, and so can their order. Write a search and the result you expect in `check`, and SDB tests it in every build. If the result is different, the build stops and the previous index stays in place.

```ts
// sdb.config.ts
import assert from "node:assert/strict"
import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"
import type { Database } from "./src/sdb.generated.ts"

export default {
  source: csv("./artworks.csv"),
  indexes: {
    artworks: {
      byId: exact("id"),
      search: contains("title", { filterBy: "department" }),
    },
  },
  check: {
    async expect(db: Database) {
      const artworks = await db.artworks.search("lamp", { where: { department: "Painting & Sculpture" } })
      assert(artworks.some((artwork) => artwork.title === "Cat Lamp"), "Cat Lamp is missing")
    },
  },
}
```

To try it, change `contains("title"` to `contains("artist"` in the config, and run `npx sdb build`. The search now looks at the names of the artists, so the test fails and the build stops.

```text
Error: Cat Lamp is missing
```

Then change it back to `title`.

## 7. Switch to 160,000 artworks

Download the data of the whole MoMA collection (74 MB).

```sh
curl -L -o moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/6aa8da0a95e87ca67ed248577bf102a5c33afb40/Artworks.csv
```

Add `moma.csv` to `.gitignore`, because the file is too large for Git.

The columns of this file have different names. With `views()`, you can make a table with the names you need in SQL. Add this line to `sdb.config.ts`.

```ts
import { views } from "static-db-builder/source/views"
```

Replace `source` with this.

```ts
source: views(csv({ moma: "./moma.csv" }), {
  artworks: `
    select ObjectID::integer as id, Title as title, coalesce(Artist, '') as artist, Department as department
    from moma where Title is not null`,
}),
```

Build again. It takes about a minute.

```sh
npx sdb build
```

You do not change any file of the page. Reload it and search for `lamp` or `starry night`.

To see how much one search reads, create `measure.ts`.

```ts
// measure.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

const files = (path: string) =>
  readFile(`public/${path}`).then((data) => new Uint8Array(data).buffer, () => null)
const reads: number[] = []
const db = await createClient(search, { files, onRead: (_path, bytes) => reads.push(bytes) })

const artworks = await db.artworks.search("lamp")
console.log({ artworks: artworks.length, files: reads.length, bytes: reads.reduce((a, b) => a + b, 0) })
```

```sh
node measure.ts
```

```text
{ artworks: 280, files: 7, bytes: 180772 }
```

The search found 280 artworks by reading 7 files, 0.18 MB in total. Downloading the four columns of the page as a CSV would take 14 MB, or 2.6 MB when compressed.

A search reads little because SDB splits the index into about 2,000 files and reads only the ones it needs for the search text. In return, the files you publish are larger than the CSV: 118 MB in total.

## Next steps

- Use your own data: choose the kinds of search in [String matching, filters, and SQL](guide/tables.md).
- Use React, or make a search API: [App integration](guide/apps.md).
- Update the data every week: [Scheduled updates with GitHub Actions](guide/schedule.md).
- Add suggestions while typing: [Autocomplete](guide/tables.md#autocomplete).
- Fix an error: [Troubleshooting](troubleshooting.md).
