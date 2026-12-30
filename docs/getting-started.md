---
description: Build a museum artwork search page from an empty directory to a deployable static site.
sidebar:
  order: 3
---

# Getting started

This tutorial builds a search page using six artworks from The Museum of Modern Art (MoMA) collection. Node.js 22.18 or later is required.

![The finished page: a search box with LAMP, a department menu, and three matching artworks with their artists](getting-started.png)

## 1. Create a project

```sh
npx static-db-builder init art-search
cd art-search
npm install
npm run dev
```

Open the URL printed in the terminal (usually `http://localhost:5173`) and type `LAMP`. Three artworks appear. Select **Painting & Sculpture** from the department menu, and only one remains.

## 2. Configure search indexes

The generated project contains four main files:

| File | Purpose |
|---|---|
| `artworks.csv` | Sample dataset (6 artworks) |
| `sdb.config.ts` | Data source and index definitions |
| `src/search.ts` | Client initialization and query wrapper |
| `index.html`, `src/main.ts` | UI with search input, department filter, and results |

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

This configuration defines two indexes on the `artworks` table (named after `artworks.csv`):

- `byId` looks up an artwork by exact `id`.
- `search` performs substring matching on `title`, ignoring case and full-width/half-width differences. Setting `filterBy: "department"` also enables filtering by department.

`byId` and `search` become the method names on your typed client.

`src/search.ts` initializes the client and calls `db.artworks.search`. Because `contains` requires at least two characters, single-character inputs return an empty array without issuing a query.

```ts
// src/search.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, { limit: 20, ...(department && { where: { department } }) })
```

## 3. Update the dataset

Append a row to `artworks.csv`:

```csv
1,Paper Lamp,Your Name,Architecture & Design
```

Leaving the dev server running, open another terminal in `art-search` and rebuild the index. Reload the page and search for `lamp` to see the new artwork.

```sh
npx sdb build
```

To use your own CSV, place it in the project and update `source`, the table name, and the column names in `sdb.config.ts`, then update the matching references in `src/search.ts`, `src/main.ts`, and `index.html`.

By default, every column in the CSV is published in the index files, and anyone can download them. To publish only specific columns, list them in `select` (for example, `select: { artworks: ["id", "title", "artist", "department"] }`).

`npx sdb build` creates the following outputs (`npm run dev` and `npm run build` run it automatically):

- `public/sdb/`: generated index files deployed with your site.
- `src/sdb.generated.ts`: typed search client definitions imported by your app. Commit this file to Git.
- `.sdb/`: local build cache containing a copy of the source data. Keep it out of Git and never deploy it.

## 4. Publish

```sh
npm run build
```

The built page and index files are written to `dist/`. Deploy `dist/` to any static host, such as GitHub Pages or Cloudflare. If you host under a subpath (such as `https://<user>.github.io/<repository>/`), see [Hosting under a subpath](guides/deploy.md#hosting-under-a-subpath).

To update the data later, edit the CSV, run `npm run build`, and redeploy `dist/`.

To add SDB to an existing app, or build a search API with React, Cloudflare Workers, Node.js, AWS Lambda, or Cloud Run, see [App integration](guides/apps.md).

## Related documentation

- [Engine comparison](guides/engines.md): choose the right search function and engine
- [String matching, filters, and SQL](guides/tables.md): configure prefix, substring, filter, and SQL queries
- [Autocomplete](guides/tables.md#autocomplete): show suggestions as the user types
- [Testing search results](guides/check.md): fail builds when search results regress
- [Scheduled updates with GitHub Actions](guides/schedule.md): automate periodic data rebuilds
- [Troubleshooting](guides/troubleshooting.md): fix build or runtime errors

---

Sample dataset source: The Museum of Modern Art (MoMA) [collection data](https://github.com/MuseumofModernArt/collection), published under [CC0](https://creativecommons.org/publicdomain/zero/1.0/) ([DOI](https://doi.org/10.5281/zenodo.25529495)).
