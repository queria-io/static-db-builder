---
title: SDB – Static Database Builder
description: A library that makes CSV and other data searchable from websites and apps, without a database server.
sidebar:
  label: Overview
  order: 1
---

SDB builds search files from your data. You put them on your site, and for each search your app reads only the files it needs.

<picture>
  <source media="(max-width: 600px)" srcset="https://sdb.staticdatabase.org/concept-narrow.png">
  <img src="https://sdb.staticdatabase.org/concept.png" alt="sdb build makes search files from your data, and you put them on static hosting. Out of many files, your app reads only the ones a search needs." width="644" height="221" style="width: 100%; height: auto">
</picture>

- You can search without setting up a database or an API server.
- You can put the search files anywhere that serves files, such as GitHub Pages or Amazon S3.
- SDB generates typed TypeScript code that calls the searches.

## Try it

Search the titles of 160,000 artworks from the [collection of The Museum of Modern Art](https://github.com/MuseumofModernArt/collection) (MoMA). The number and size of the files that each search reads are shown below the search box.

<iframe src="/demo/" title="Search artworks" loading="lazy" style="width: 100%; height: 480px; border: 0"></iframe>

[Open the demo on its own page](https://sdb.staticdatabase.org/demo/) / [Read the source](https://github.com/udus122/static-db-builder/tree/main/site/demo)

## How to use it

In a config file, write where the data is and which searches you want. This example searches `items.csv` by ID and by product name. You can filter the search by category.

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

One command builds the search files and the code that calls the searches.

```sh
npx sdb build
```

In your app, call the searches by the names in the config.

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

await db.items.byId("001")
await db.items.search("speaker", { where: { category: "audio" } })
```

To build a working page, follow [Getting started](getting-started.md).

## When to use it

SDB suits data that the owner of the site updates, such as products, addresses, companies, or articles. After you update the data, run `npx sdb build` to build the files again.

Use a database server when:

- Visitors write data.
- Changes must appear in the search results within seconds.
- Different visitors may see different data. Anyone can download everything in the files that you put on your site.

## How it works

<picture>
  <source media="(max-width: 600px)" srcset="https://sdb.staticdatabase.org/overview-narrow.svg">
  <img src="https://sdb.staticdatabase.org/overview.svg" alt="SDB reads your data and sdb.config.ts, and builds an index of static files and typed search functions. Your app calls the functions, which read the index over HTTP." width="644" height="290" style="width: 100%; height: auto">
</picture>

The search files that SDB builds are called an index. An index is split into small files. For each search, the code that SDB generates picks the files it needs and reads them.

- You can put the index in the folder of your site, or in Amazon S3, Google Cloud Storage, or Cloudflare R2. You can also go back to an earlier version. See [Deploy and switch versions](guide/deploy.md).
- If you write the results you expect in the config, SDB stops before publishing when a search returns something else. See [Check search results](guide/check.md).

[staticdatabase.org](https://staticdatabase.org), a site by the same developer, explains other ways to search without a database server.

## Use with an AI agent

A skill teaches agents such as Claude Code, Codex, and Cursor to use SDB. Run this in the folder of your project:

```sh
npx skills add udus122/static-db-builder
```

The docs are also in the npm package, under `node_modules/static-db-builder/docs/`. [llms.txt](https://sdb.staticdatabase.org/llms.txt) lists every page.

## What to read next

- [Getting started](getting-started.md): build a search page from a CSV and publish it
- [Search a table](guide/tables.md): choose the kinds of search
- [Search from your app](guide/apps.md): use React, or make a search API
- [Troubleshooting](troubleshooting.md): fix an error, or find why a row is missing from the results
