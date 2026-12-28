---
title: SDB – Static Database Builder
description: A library that makes CSV and other data searchable from websites and apps, without a database server.
sidebar:
  label: Overview
  order: 1
---

SDB splits your data into small search files. Your app reads only the files that a search needs.

<picture>
  <source media="(max-width: 600px)" srcset="https://sdb.staticdatabase.org/concept-narrow.png">
  <img src="https://sdb.staticdatabase.org/concept.png" alt="sdb build makes search files from your data, and you put them on static hosting. Out of many files, your app reads only the ones a search needs." width="644" height="221" style="width: 100%; height: auto">
</picture>

## Try it

Search the titles of 160,000 artworks from the [collection of The Museum of Modern Art](https://github.com/MuseumofModernArt/collection) (MoMA).

<iframe src="/demo/" title="Search artworks" loading="lazy" style="width: 100%; height: 480px; border: 0"></iframe>

[Open the demo on its own page](https://sdb.staticdatabase.org/demo/) / [Read the source](https://github.com/udus122/static-db-builder/tree/main/site/demo)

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
- [Search a table](guide/tables.md): choose the kinds of search
- [Search from your app](guide/apps.md): use React, or make a search API
- [Deploy and switch versions](guide/deploy.md): use your site, or storage such as Amazon S3
- [Troubleshooting](troubleshooting.md): fix an error, or find why a row is missing from the results
- [staticdatabase.org](https://staticdatabase.org): learn about other ways to search without a server (a site by the same developer)
- [llms.txt](https://sdb.staticdatabase.org/llms.txt): the list of all pages
