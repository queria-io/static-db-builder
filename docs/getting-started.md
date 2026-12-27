---
description: Build a search page for museum artworks from a CSV file, from an empty folder to a page you can publish.
sidebar:
  order: 2
---

# Getting started

This tutorial builds a page that searches the artworks of a museum by part of the title and by department. The search runs in the browser and reads static files, so you do not need a database or an API server. You start with six artworks, then switch to the full collection of 160,000 and measure how much data one search reads.

![The finished page: a search box with LAMP, a department menu, and three matching artworks with their artists](getting-started.png)

You need Node.js 22.18 or later, which runs TypeScript files as they are.

## 1. Create a project

```sh
mkdir art-search && cd art-search
npm init -y
npm pkg set type=module scripts.dev="vite" scripts.build="sdb build && vite build"
npm install static-db-builder vite
```

`static-db-builder` builds the search files. It also installs DuckDB, which only the build uses. `vite` serves the page while you work on it and bundles it for publishing.

Create `.gitignore` for the files that you can build again.

```text
# .gitignore
node_modules/
dist/
public/sdb/
.sdb/
moma.csv
```

## 2. Add the data

Save this as `artworks.csv`. The rows are from the [collection data](https://github.com/MuseumofModernArt/collection) that The Museum of Modern Art (MoMA) in New York publishes under [CC0](https://creativecommons.org/publicdomain/zero/1.0/) ([DOI](https://doi.org/10.5281/zenodo.25529495)).

```csv
id,title,artist,department
1962,Anywhere Lamp,Greta Von Nessen,Architecture & Design
2449,Ceiling Lamp,Marianne Brandt,Architecture & Design
56618,Untitled Film Still #21,Cindy Sherman,Photography
78682,Broadway Boogie Woogie,Piet Mondrian,Painting & Sculpture
79802,The Starry Night,Vincent van Gogh,Painting & Sculpture
81901,Cat Lamp,Alexander Calder,Painting & Sculpture
```

## 3. Define the searches

Create `sdb.config.ts` with the location of the data and the searches your app needs.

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

- `artworks` is the table, named after the file.
- `byId` and `search` are names you choose. They become functions in your app.
- `exact` finds rows by a whole value, and `contains` by part of one. `filterBy` lets you narrow the search by department, and `contains` ignores case, so `LAMP` finds "Lamp".
- The index includes every column of the file, and anyone who can open the page can download it. When your own data has columns that must stay private, such as costs or emails, list the public ones: `select: { artworks: ["id", "title"] }`.

## 4. Build the search files

```sh
npx sdb build
```

The build prints the type of each column.

```text
artworks.id  integer()
artworks.title  text()
artworks.artist  text()
artworks.department  text()
```

The build created three things:

- `public/sdb/` holds the search files, called the index. The browser reads them.
- `src/sdb.generated.ts` holds the column types and the list of searches. Your app imports it, so commit it to Git.
- `.sdb/` holds a copy of the source data that the build reads. Keep it out of Git, and do not publish it.

## 5. Search from Node.js

Create `try.ts` to check the searches before you make the page. It reads the index from your disk.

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

Every search returns an array of rows, and an empty one when nothing matches. For a key without repeated values, take the first row: `const [artwork] = await db.artworks.byId(79802)`.

An editor that supports TypeScript completes the names of the searches and columns, and marks a misspelled one.

## 6. Make the search page

Create `index.html` with a search box, a department menu, and a list for the results.

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Artworks</title>
  </head>
  <body>
    <form>
      <input name="text" type="search" placeholder="lamp" aria-label="Title" />
      <select name="department" aria-label="Department">
        <option value="">All departments</option>
        <option>Architecture &amp; Design</option>
        <option>Drawings &amp; Prints</option>
        <option>Painting &amp; Sculpture</option>
        <option>Photography</option>
      </select>
    </form>
    <ul id="results"></ul>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

Create `src/search.ts`. It opens the index and calls `search` from your config. SDB works out which files to read from the search text.

```ts
// src/search.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, { limit: 20, ...(department && { where: { department } }) })
```

Create `src/main.ts`. It handles the form and the list of results, and calls `find` each time the form changes.

```ts
// src/main.ts
import { find } from "./search.ts"

const [form] = document.forms
const results = document.getElementById("results")

const read = () => {
  const data = new FormData(form)
  return { text: String(data.get("text")).trim(), department: String(data.get("department")) }
}

const line = (text: string) => {
  const li = document.createElement("li")
  li.textContent = text
  return li
}

const show = async () => {
  const { text, department } = read()
  const artworks = await find(text, department)
  const now = read()
  // Drop the result when the form has changed during the search
  if (now.text !== text || now.department !== department) return
  results?.replaceChildren(...artworks.map(({ title, artist }) => line(`${title}, ${artist}`)))
}

form.addEventListener("input", show)
form.addEventListener("submit", (event) => event.preventDefault())
```

Create `vite.config.ts`. With this setting, Vite answers a request for a missing file with 404, as static hosting does. By default it returns `index.html`, which a search cannot read.

```ts
// vite.config.ts
export default { appType: "mpa" }
```

The client reads the index from the root of the site, where Vite serves the `public` folder. `contains` needs at least two characters, so `find` returns nothing for shorter text. The page shows the first 20 results. With more data, these can all be from one department. See [Filter](guide/tables.md#filter).

Start the page.

```sh
npm run dev
```

Open the address it prints, which is usually `http://localhost:5173`, and type `LAMP`. Three artworks appear. If you choose Painting & Sculpture, only one of them is left.

## 7. Check the results on every build

When the data changes, a search can stop returning what your visitors expect. Add `check` to the config to test the new index before it replaces the current one.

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

Delete the line of `Cat Lamp` from `artworks.csv` and run `npx sdb build`. The build stops with this error, and `public/sdb/` keeps the previous index.

```text
Error: Cat Lamp is missing
```

Put the line back, add an artwork of your own, and build again. Reload the page to find the new artwork.

## 8. Search 160,000 artworks

With six artworks, a page could also download the whole list and filter it in the browser. The full MoMA collection is too large for that, so use it to try the index. Download it as `moma.csv` (74 MB).

```sh
curl -L -o moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/6aa8da0a95e87ca67ed248577bf102a5c33afb40/Artworks.csv
```

This file has more columns, with other names. Import `views` in `sdb.config.ts`, and change `source` to make the table `artworks` from it with SQL.

```ts
import { views } from "static-db-builder/source/views"
```

```ts
source: views(csv({ moma: "./moma.csv" }), {
  artworks: `
    select ObjectID::integer as id, Title as title, coalesce(Artist, '') as artist, Department as department
    from moma where Title is not null`,
}),
```

```sh
npx sdb build
```

This build takes about a minute. `src/sdb.generated.ts` stays the same, so the page needs no change. Reload it and search for `lamp` or `starry night`. To see how much one search reads, create `measure.ts`.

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

As a CSV, the four columns that the page uses are 14 MB, or 2.6 MB when compressed. This search read 0.18 MB and found 280 artworks. The index is larger than the CSV: all of its files together take 118 MB on the host.

When you rebuilt the index, SDB did the following:

- It split the index into 2,000 files, and each search reads only the ones it needs. The only setting you changed is `source`.
- It generated the code that finds those files from the same config, so the app and the index always match.
- It ran the check from step 7 on the new index.

To move the index to cloud storage, change `host` in the config. To try another file format, change the search function. `sdb benchmark` compares the settings before and after a change on your own data. See [Compare search settings](guide/benchmark.md).

## 9. Publish

```sh
npm run build
```

This builds the index, runs the check, and writes the whole site to `dist/`. Upload that folder to any static hosting, such as GitHub Pages or Cloudflare. If the site is not at the root of its domain, as with `https://<user>.github.io/<repository>/`, write `createClient(search, { from: "/<repository>/" })` and build the page with `vite build --base=/<repository>/`.

To update the data later, change the CSV file, run `npm run build`, and upload `dist/` again.

## Next steps

- Add autocomplete, SQL, and similar artworks to this project: [Add more kinds of search](more-searches.md) continues from here.
- Use your own table: [Choose an engine](guide/engines.md) shows which search fits your data, and [Configuration](reference/config.md) covers Parquet files and column types.
- Sort, combine conditions, or use SQL: [Search a table](guide/tables.md).
- Update the data without deploying the app: [Deploy and switch versions](guide/deploy.md) puts the index in cloud storage.
- Rebuild and publish every week: [Update the data on a schedule](guide/schedule.md) has a GitHub Actions workflow for this page.
- Use React, or make a search API on Cloudflare Workers or Node.js: [Search from your app](guide/apps.md).
