---
description: Build a small product search from a CSV file, from an empty folder to a page you can publish.
sidebar:
  order: 2
---

# Getting started

This tutorial builds a page that searches a list of products by part of the name and by category. The search runs in the browser and reads static files, so there is no server to run. Near the end, you switch to 100,000 products and see how little one search reads.

![The finished page: a search box with SPEAKER, a category menu, and three matching products with prices](getting-started.png)

You need Node.js 22.18 or later, which runs TypeScript files as they are.

## 1. Create a project

```sh
mkdir product-search && cd product-search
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
large.csv
```

## 2. Add the data

Save this as `items.csv`.

```csv
id,title,category,price
001,Water bottle,kitchen,1800
002,Bluetooth speaker,audio,4500
003,Desk speaker,audio,7200
004,Waterproof case,accessories,2400
005,Speaker stand,accessories,3100
006,Coffee grinder,kitchen,5600
```

## 3. Say how to search

Create `sdb.config.ts`. It says where the data is and which searches your app needs.

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      search: contains("title", {
        filterBy: "category",
        normalize: ["nfkc", "lowercase"],
      }),
    },
  },
}
```

- `items` is the table, named after the file.
- `byId` and `search` are names you choose. They become functions in your app.
- `exact` finds rows by a whole value, and `contains` by part of one. `filterBy` lets you narrow the search by category, and `normalize` makes `SPEAKER` match "speaker".

## 4. Build the search files

```sh
npx sdb build
```

The build prints the type of each column.

```text
items.id  text()  warning: kept as text because numbers would change "001". Set types in csv() to convert it
items.title  text()
items.category  text()
items.price  integer()
```

`id` stays text because `001` would become `1` as a number, so the warning is fine here. The build created two things:

- `public/sdb/` holds the search files, called the index. The browser reads them.
- `src/sdb.generated.ts` holds the column types and the list of searches. Your app imports it, so commit it to Git.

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

const all = await db.items.search("speaker")
const audio = await db.items.search("speaker", { where: { category: "audio" } })

console.log(all.map((item) => item.title))
console.log(audio.map((item) => item.title))
console.log(await db.items.byId("001"))
```

```sh
node try.ts
```

```text
[ 'Bluetooth speaker', 'Desk speaker', 'Speaker stand' ]
[ 'Bluetooth speaker', 'Desk speaker' ]
[
  {
    id: '001',
    title: 'Water bottle',
    category: 'kitchen',
    price: 1800
  }
]
```

An editor that supports TypeScript completes the names of the searches and columns, and marks a misspelled one.

## 6. Make the search page

Create `index.html` with a search box, a category menu, and a list for the results.

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Products</title>
  </head>
  <body>
    <form>
      <input name="text" type="search" placeholder="speaker" aria-label="Product name" />
      <select name="category" aria-label="Category">
        <option value="">All categories</option>
        <option value="accessories">Accessories</option>
        <option value="audio">Audio</option>
        <option value="kitchen">Kitchen</option>
      </select>
    </form>
    <ul id="results"></ul>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

Create `src/main.ts`. It runs the search each time the form changes.

```ts
// src/main.ts
import { createClient, httpFiles } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search, { files: httpFiles("/") })
const [form] = document.forms
const results = document.getElementById("results")

const read = () => {
  const data = new FormData(form)
  return { text: String(data.get("text")).trim(), category: String(data.get("category")) }
}

const find = async (text: string, category: string) =>
  text.length < 2 ? [] : db.items.search(text, category ? { where: { category } } : {})

const line = ({ title, price }: Rows["items"]) => {
  const li = document.createElement("li")
  li.textContent = `${title}: ${price} yen`
  return li
}

const show = async () => {
  const { text, category } = read()
  const items = await find(text, category)
  const now = read()
  // Drop the result when the form has changed during the search
  if (now.text === text && now.category === category) results?.replaceChildren(...items.slice(0, 20).map(line))
}

form.addEventListener("input", show)
form.addEventListener("submit", (event) => event.preventDefault())
```

Create `vite.config.ts`. With this setting, Vite answers a request for a missing file with 404, as static hosting does. By default it returns `index.html`, which a search cannot read.

```ts
// vite.config.ts
export default { appType: "mpa" }
```

`httpFiles("/")` reads the index from the root of the site, where Vite serves the `public` folder. `contains` needs at least two characters, so `find` returns nothing for shorter text. The page shows the first 20 results.

Start the page.

```sh
npm run dev
```

Open the address it prints, which is usually `http://localhost:5173`, and type `SPEAKER`. Three products appear. Choose Audio, and two remain.

## 7. Check the results on every build

When the data changes, a search can stop returning what your visitors expect. Add `check` to the config to test the new index before it replaces the current one.

```ts
// sdb.config.ts
import assert from "node:assert/strict"
import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"
import type { Database } from "./src/sdb.generated.ts"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      search: contains("title", {
        filterBy: "category",
        normalize: ["nfkc", "lowercase"],
      }),
    },
  },
  check: {
    async expect(db: Database) {
      const items = await db.items.search("speaker", { where: { category: "audio" } })
      assert(items.some((item) => item.title === "Desk speaker"), "Desk speaker is missing")
    },
  },
}
```

Delete the line of `Desk speaker` from `items.csv` and run `npx sdb build`. The build stops with this error, and `public/sdb/` keeps the previous index.

```text
Error: Desk speaker is missing
```

Put the line back, add a product of your own, and build again. Reload the page to find the new product.

## 8. Search 100,000 products

Six products do not need an index. A page could download the whole list and filter it. Try a list where that is too much to download. Create `make-data.ts`, which adds 100,000 products to yours.

```ts
// make-data.ts
import { readFileSync, writeFileSync } from "node:fs"

const makers = ["Aoba", "Birch", "Cobalt", "Delta", "Ember", "Fjord", "Grove", "Harbor", "Nova", "Onyx"]
const kinds = ["speaker,audio", "headphones,audio", "coffee grinder,kitchen", "phone case,accessories"]

const row = (_: unknown, i: number) => {
  const [kind, category] = kinds[i % 4].split(",")
  return `P${i},${makers[i % 10]} ${kind} ${10_000 + i},${category},${1000 + (i % 9000)}`
}
const rows = Array.from({ length: 100_000 }, row)

writeFileSync("large.csv", readFileSync("items.csv", "utf8") + rows.join("\n") + "\n")
```

Change `source` in `sdb.config.ts` to read the new file as the table `items`.

```ts
source: csv({ items: "./large.csv" }),
```

```sh
node make-data.ts
npx sdb build
```

`src/sdb.generated.ts` stays the same, so the page needs no change. Reload it and search for `nova speaker`. To see how much one search reads, create `measure.ts`.

```ts
// measure.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

const files = (path: string) =>
  readFile(`public/${path}`).then((data) => new Uint8Array(data).buffer, () => null)
const reads: number[] = []
const db = await createClient(search, { files, onRead: (_path, bytes) => reads.push(bytes) })

const items = await db.items.search("nova speaker")
console.log({ products: items.length, files: reads.length, bytes: reads.reduce((a, b) => a + b, 0) })
```

```sh
node measure.ts
```

```text
{ products: 5000, files: 2, bytes: 19108 }
```

The list is 4.3 MB, or 0.8 MB when compressed. This search finds 5,000 products by reading 19 KB. When the page opens, it also reads `manifest.json`, which is 4 KB.

You did not write the code that makes this work:

- SDB split the index into 346 files, so that a search reads only the ones it needs. The config stayed the same, apart from the file name.
- The code that finds those files in the app is generated from the same config, so it always matches the index.
- Your check ran on the new index too.

If the index later goes to cloud storage, or another file format suits the data better, you change `host` or the search in the config. `sdb benchmark` compares the choices on your own data. See [Compare search settings](guide/benchmark.md).

## 9. Publish

```sh
npm run build
```

This builds the index, runs the check, and writes the whole site to `dist/`. Upload that folder to any static hosting, such as GitHub Pages or Cloudflare. If the site is not at the root of its domain, as with `https://<user>.github.io/<repository>/`, change `httpFiles("/")` to `httpFiles("/<repository>/")` and build the page with `vite build --base=/<repository>/`.

To update the data later, change the CSV file, run `npm run build`, and upload `dist/` again.

## Next steps

- Use your own table: [Choose an engine](guide/engines.md) shows which search fits your data, and [Configuration](reference/config.md) covers Parquet files and column types.
- Sort, combine conditions, or use SQL: [Search a table](guide/tables.md).
- Update the data without deploying the app: [Deploy and switch versions](guide/deploy.md) puts the index in cloud storage.
- Search from a server or Cloudflare Workers: [Client](reference/client.md).
