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

## Install

```sh
npm install static-db-builder
```

This also installs DuckDB, which SDB uses at build time. `static-db-builder/client`, the part your app imports, does not load DuckDB, so DuckDB stays out of your app bundle.

## Usage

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

Run `npx sdb build`. It creates two things:

- `public/sdb/`: the search index, which you serve with your site. Add it to `.gitignore`.
- `src/sdb.generated.ts`: the column types and the list of searches, which your app imports. Commit this file to Git.

In your app, pass the generated `search` to `createClient`.

```ts
import { createClient, httpFiles } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search, { files: httpFiles("/") })

await db.items.byId("001")
await db.items.suggest("Water")
await db.items.search("speaker", { where: { category: "audio" } })
type Item = Rows["items"]
```

## Next steps

- [Search a table](guide/tables.md): choose a search, filter, use any condition, or use SQL
- [Check search results](guide/check.md): check the expected results on every build
- [Deploy and switch versions](guide/deploy.md): put the index in cloud storage or on a server
- [Design](design.md): how SDB is put together, and what it does and does not cover

## About staticdatabase.org

[staticdatabase.org](https://staticdatabase.org) explains static databases in general. The same maintainer runs that site and develops SDB. SDB is one tool for building static databases, not a standard or a reference implementation.
