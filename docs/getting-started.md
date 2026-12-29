---
description: Build a page that searches museum artworks, from an empty folder to a site you can publish.
sidebar:
  order: 2
---

# Getting started

In this tutorial, you build a page that searches museum artworks by title, and get it ready to publish. You do not need a database or an API server.

![The finished page: a search box with LAMP, a department menu, and three matching artworks with their artists](getting-started.png)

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

Keep the page running, open another terminal in `art-search`, and build the search files again. Then reload the page and search for `lamp`. The new line appears.

```sh
npx sdb build
```

To use your own CSV, put it in the project, and change `source`, the table name, and the column names in `sdb.config.ts`. Then change the names in `src/search.ts` and `src/main.ts` to match, and the choices of the menu in `index.html`.

Watch for columns that must stay private. By default, every column of the CSV is published. To publish only some of them, add a list to the config, such as `select: { artworks: ["id", "title", "artist", "department"] }`.

`npx sdb build` creates these files. `npm run dev` and `npm run build` also run it.

- `public/sdb/`: the search files. Together they are called the index. You publish them with the page.
- `src/sdb.generated.ts`: the code that your page uses to call the searches. Commit it to Git.
- `.sdb/`: a copy of the source data for the build. Keep it out of Git, and do not publish it.

## 4. Publish

```sh
npm run build
```

The page and the index are now in `dist/`. Upload this folder to static hosting such as GitHub Pages or Cloudflare.

If the address of your site has a path, as in `https://<user>.github.io/<repository>/`, change two things:

- In `src/search.ts`, write `createClient(search, { from: import.meta.env.BASE_URL })`. Vite replaces `import.meta.env.BASE_URL` with the path of the site.
- In `package.json`, change `vite build` to `vite build --base=/<repository>/`.

To update the data, edit the CSV, run `npm run build` again, and upload `dist/` again.

## 5. Add SDB to your app

To add the same search to an app you already have, do this in the folder of the app.

1. Run `npm install static-db-builder`. Check that `package.json` has `"type": "module"`.
2. Put your data and `sdb.config.ts` there, and run `npx sdb build`.
3. In `package.json`, put `sdb build &&` before the build command of the app.
4. Add `public/sdb/` and `.sdb/` to `.gitignore`.

Then call the search from the code of the app.

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)
const artworks = await db.artworks.search("lamp")
```

For React, and for a search API on Cloudflare Workers and other places, see [App integration](guides/apps.md).

The [demo](live-demo.md) searches 160,000 artworks in the same way, and shows how much each search reads.

## Next steps

- Use your own data: choose the kinds of search in [String matching, filters, and SQL](guides/tables.md).
- Stop the build when the results are not what you expect: [Testing search results](guides/check.md).
- Compare the speed of different settings: [Benchmarks](guides/benchmark.md).
- Update the data every week: [Scheduled updates with GitHub Actions](guides/schedule.md).
- Add suggestions while typing: [Autocomplete](guides/tables.md#autocomplete).
- Fix an error: [Troubleshooting](guides/troubleshooting.md).
