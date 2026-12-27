---
title: SDB – Static Database Builder
description: A library that builds search files from tables and generates typed search functions for your app.
sidebar:
  label: Overview
  order: 1
---

SDB (Static Database Builder) builds search files, called indexes, from CSV, Parquet, or FDL tables, and generates the functions your app uses to search them. The indexes are static files, so you can put them on a static site or in cloud storage and search them without running a database server.

<picture>
  <source media="(max-width: 600px)" srcset="https://sdb.staticdatabase.org/overview-narrow.svg">
  <img src="https://sdb.staticdatabase.org/overview.svg" alt="SDB reads your data and sdb.config.ts, and builds an index of static files and typed search functions. Your app calls the functions, which read the index over HTTP." width="644" height="290" style="width: 100%; height: auto">
</picture>

## Try it

Search 160,000 artworks in the [MoMA collection data](https://github.com/MuseumofModernArt/collection) (CC0) by title. The index is served as static files from the same site as this page, so the demo runs without a database server. The number and size of the files that each search reads are shown below the search box.

<iframe src="/demo/" title="Search artworks" loading="lazy" style="width: 100%; height: 480px; border: 0"></iframe>

[Open the demo on its own page](https://sdb.staticdatabase.org/demo/), or read [the source of the demo](https://github.com/queria-io/static-db-builder/tree/main/site/demo).

## What SDB does

- Reads your data and decides the type of each column.
- Splits the index into files for each search, so that one search reads only a small part of it.
- Checks that the files fit within the file count and file size limits of the host.
- Runs the searches in your config against the new index, and keeps the previous index if the results are not what you expect.
- Generates search functions and column types in TypeScript for your app.
- Uploads the index to cloud storage and switches to the new version. You can also switch back to an earlier version.

## When to use SDB

SDB fits apps that search data someone else updates, such as a product list, an address table, a company register, or a set of articles. When the data changes, you rebuild the index. Visitors cannot change the data.

| What you need | Use |
|---|---|
| Search from a website or an API, over data that you rebuild now and then | SDB |
| Users add or change rows, or see changes within seconds | A database server |
| Different users may see different rows | A database server, or an API of your own in front of the index. Anyone who can download the index can read all of it |
| Analyze large tables with SQL, or share a dataset with other people | Parquet or Iceberg tables, read with a tool such as DuckDB. [FDL](https://fdl.queria.io) publishes tables with versions and descriptions, and SDB can build an index from them |

## Example

Set the location of the data and define the searches.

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

After `npx sdb build`, your app calls the searches by the names in the config.

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

await db.items.byId("001")
await db.items.search("speaker", { where: { category: "audio" } })
```

[Getting started](getting-started.md) builds a search page with a config like this one, from an empty folder to a site you can publish.

## Use with an AI agent

A skill tells agents such as Claude Code, Codex, and Cursor how to add a search with SDB. Install it in your project:

```sh
npx skills add queria-io/static-db-builder
```

The docs are also in the npm package, under `node_modules/static-db-builder/docs/`, so an agent reads the ones for the version you use. [llms.txt](https://sdb.staticdatabase.org/llms.txt) lists every page of this site.

## Next steps

- [Getting started](getting-started.md): build a search page from a CSV file
- [Add more kinds of search](more-searches.md): add autocomplete, SQL, and similar items, and change an index without changing the app
- [Choose an engine](guide/engines.md): which search and file format to use for your data
- [Search a table](guide/tables.md): filter, use any condition, or use SQL
- [Search from your app](guide/apps.md): React, Cloudflare Workers, and Node.js
- [Check search results](guide/check.md): check the expected results on every build
- [Deploy and switch versions](guide/deploy.md): put the index in cloud storage or on a server
- [Update the data on a schedule](guide/schedule.md): rebuild and publish with GitHub Actions
- [Troubleshooting](troubleshooting.md): find the cause of an error or of missing results
- [Design](design.md): terms, scope, and how the core and the plugins fit together

## About staticdatabase.org

[staticdatabase.org](https://staticdatabase.org) explains static databases in general, and the [patterns](https://staticdatabase.org/patterns/) they follow. The same maintainer runs that site and develops SDB. SDB is one of the tools for building static databases.
