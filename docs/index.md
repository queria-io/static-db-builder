---
title: SDB
description: A library that builds search files from tables and generates typed search functions for your app.
sidebar:
  label: Getting started
  order: 1
---

SDB (Static Database Builder) builds search files, called indexes, from CSV, Parquet, or FDL tables, and generates the functions your app uses to search them. The indexes are static files, so you can put them on a static site or in cloud storage and search them without running a database server.

## What SDB does

- Reads your data and decides the type of each column.
- Splits the files for each search so that your app downloads as little as possible.
- Checks that the files fit within the file count and file size limits of the host.
- Runs the searches in your config against the new index, and keeps the previous index if the results are not what you expect.
- Generates search functions and column types in TypeScript for your app.
- Uploads the index to cloud storage and switches to the new version. You can also switch back to an earlier version.

## When to use SDB

SDB fits apps that search data someone else updates, such as a product list, an address table, a company register, or a set of articles. You rebuild the index when the data changes, and visitors only read it.

| What you need | Use |
|---|---|
| Search from a website or an API, over data that you rebuild now and then | SDB |
| Users add or change rows, or see changes within seconds | A database server |
| Different users may see different rows | A database server, or an API of your own in front of the index. Anyone who can download the index can read all of it |
| Analyze large tables with SQL, or share a dataset with other people | Parquet or Iceberg tables, read with a tool such as DuckDB. [FDL](https://www.npmjs.com/package/@queria-io/fdl) publishes tables with versions and descriptions, and SDB can build an index from them |

## Try it

This takes a table of three products from a CSV file to a working search. You need Node.js 22.18 or later, which runs TypeScript files as they are.

### 1. Install

```sh
mkdir my-search && cd my-search
npm init -y
npm pkg set type=module
npm install static-db-builder
```

This also installs DuckDB, which SDB uses at build time. `static-db-builder/client`, the part your app imports, does not load DuckDB, so DuckDB stays out of your app bundle.

### 2. Add the data

Save this as `items.csv`.

```csv
id,title,category
001,Water bottle,kitchen
002,Bluetooth speaker,audio
003,Desk speaker,audio
```

### 3. Write the config

In `sdb.config.ts`, say where your data is and how you want to search each column.

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact, prefix } from "static-db-builder/engine/parquet"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      suggest: prefix("title"),
      search: contains("title", { filterBy: "category" }),
    },
  },
}
```

`items` is the table, named after the file. `byId`, `suggest`, and `search` are names you choose for the searches.

### 4. Build

```sh
npx sdb build
```

The build prints the type it chose for each column. `id` stays text because `001` would become `1` as a number. It creates two things:

- `public/sdb/`: the search index, which you serve with your site. Add it to `.gitignore`.
- `src/sdb.generated.ts`: the column types and the list of searches, which your app imports. Commit this file to Git.

### 5. Search

Save this as `try.ts`. It reads the index from your disk.

```ts
// try.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

const files = async (path: string) => new Uint8Array(await readFile(`public/${path}`)).buffer
const db = await createClient(search, { files })

console.log(await db.items.byId("001"))
console.log(await db.items.suggest("Water"))
console.log(await db.items.search("speaker", { where: { category: "audio" } }))
```

```sh
node try.ts
```

Every search returns an array of rows, and an empty one when nothing matches. The first two return the water bottle, and the last one returns both speakers. For a key without repeated values, take the first row: `const [item] = await db.items.byId("001")`.

## Search from a website

In the browser, read the files over HTTP with `httpFiles`. This code works when `public/` is the root of the site, as in Vite and Next.js.

```ts
import { createClient, httpFiles } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search, { files: httpFiles("/") })

const items: Rows["items"][] = await db.items.search("speaker")
```

[Client](reference/client.md) explains how to read the index from another folder, from cloud storage, and in Cloudflare Workers.

## Next steps

- [Choose an engine](guide/engines.md): which search and file format to use for your data
- [Search a table](guide/tables.md): filter, use any condition, or use SQL
- [Check search results](guide/check.md): check the expected results on every build
- [Deploy and switch versions](guide/deploy.md): put the index in cloud storage or on a server
- [Design](design.md): how SDB is put together, and what it does and does not cover

## About staticdatabase.org

[staticdatabase.org](https://staticdatabase.org) explains static databases in general, and the [patterns](https://staticdatabase.org/patterns/) they follow. The same maintainer runs that site and develops SDB. SDB is one tool for building static databases, not a standard or a reference implementation.
