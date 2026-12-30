---
title: SDB – Static Database Builder
description: Build static search indexes and typed TypeScript search functions from CSV and Parquet data.
sidebar:
  label: Overview
  order: 1
---

SDB generates search indexes and typed TypeScript search functions from CSV, Parquet, and other tabular datasets. Host the generated index files on a static site or object storage to query them directly from the browser, Cloudflare Workers, or Node.js—no database server required.

<picture>
  <source media="(max-width: 600px)" srcset="https://sdb.staticdatabase.org/concept-narrow.png">
  <img src="https://sdb.staticdatabase.org/concept.png" alt="sdb build generates index files from your data for static hosting. At query time, your app fetches only the files needed for each query." width="644" height="221" style="width: 100%; height: auto">
</picture>

Try the [live demo](live-demo.md), which searches 160,000 artworks directly in the browser.

## How it works

1. Define your data source and search indexes in `sdb.config.ts`.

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

2. Generate the search indexes and TypeScript client.

```sh
npx sdb build
```

3. Query the generated client from your app using the index names in your config.

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

await db.artworks.byId("1962")
await db.artworks.search("lamp", { where: { department: "Architecture & Design" } })
```

Follow [Getting started](getting-started.md) to build and deploy a working search page with this dataset.

## When to use SDB

SDB fits read-heavy datasets updated by the site owner, such as product catalogs, addresses, or articles.

Use a database server instead when:

- Users need to write or edit data
- Updates must appear in search results within seconds
- Different users must see different rows (published index files are publicly downloadable)

## Related documentation

- [Demo](live-demo.md): try browser search on 160,000 artworks
- [Getting started](getting-started.md): build a search page from a CSV file and deploy it
- [Engine comparison](guides/engines.md): choose the right search function and engine
- [String matching, filters, and SQL](guides/tables.md): configure exact, prefix, substring, filter, and SQL queries
- [App integration](guides/apps.md): add SDB to an existing app, React, or a search API
- [Deployment and rollback](guides/deploy.md): host indexes with your site or in cloud storage
- [Troubleshooting](guides/troubleshooting.md): diagnose build errors, runtime errors, and missing rows
- [staticdatabase.org](https://staticdatabase.org): overview of serverless static database patterns

For AI coding agents (Claude Code, Codex, Cursor), install the SDB skill with `npx skills add udus122/static-db-builder` or use [llms.txt](https://sdb.staticdatabase.org/llms.txt).
