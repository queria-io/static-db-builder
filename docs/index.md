---
title: SDB – Static Database Builder
description: A library that makes CSV and other data searchable from websites and apps, without a database server.
sidebar:
  label: Overview
  order: 1
---

SDB splits your data into small search files. Your app reads only the files that a search needs. The search runs in the browser, or in Cloudflare Workers, so you do not need a search server.

<picture>
  <source media="(max-width: 600px)" srcset="https://sdb.staticdatabase.org/concept-narrow.png">
  <img src="https://sdb.staticdatabase.org/concept.png" alt="sdb build makes search files from your data, and you put them on static hosting. Out of many files, your app reads only the ones a search needs." width="644" height="221" style="width: 100%; height: auto">
</picture>

Try the [demo](live-demo.md), which searches 160,000 rows.

## How to use it

1. In a config file, write where the data is and which searches you want.

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      search: contains("title", { filterBy: "category" }),
    },
  },
}
```

2. Build the search files and the code that calls the searches.

```sh
npx sdb build
```

3. In your app, call the searches by the names in the config.

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

await db.items.byId("001")
await db.items.search("speaker", { where: { category: "audio" } })
```

To build a working page, follow [Getting started](getting-started.md).

## When to use it

SDB suits data that the owner of the site updates, such as products, addresses, or articles.

Use a database server when:

- Visitors write data
- Changes must appear in the search results within seconds
- Different visitors may see different data (anyone can download the files on your site)

## Use with an AI agent

Add a skill that teaches agents such as Claude Code, Codex, and Cursor to use SDB.

```sh
npx skills add udus122/static-db-builder
```

## What to read next

- [Getting started](getting-started.md): build a search page from a CSV and publish it
- [String matching, filters, and SQL](guides/tables.md): choose the kinds of search
- [App integration](guides/apps.md): use React, or make a search API
- [Deployment and rollback](guides/deploy.md): use your site, or storage such as Amazon S3
- [Troubleshooting](guides/troubleshooting.md): fix an error, or find why a row is missing from the results
- [staticdatabase.org](https://staticdatabase.org): learn about other ways to search without a server (a site by the same developer)
- [llms.txt](https://sdb.staticdatabase.org/llms.txt): the list of all pages
