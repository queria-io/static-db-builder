---
title: SDB
description: A library that builds search files from tables and generates typed search functions for your app.
sidebar:
  label: Overview
  order: 1
---

SDB (Static Database Builder) builds search files, called indexes, from CSV, Parquet, or FDL tables, and generates the functions your app uses to search them. The indexes are static files, so you can put them on a static site or in cloud storage and search them without running a database server.

## Try it

Search 160,000 artworks in the [MoMA collection data](https://github.com/MuseumofModernArt/collection) (CC0) by title. There is no database server: the files of the index are on the same static host as this page. Below the search box, you can see how many of them each search reads.

<iframe src="/demo/" title="Search artworks" loading="lazy" style="width: 100%; height: 480px; border: 0"></iframe>

[Open the demo on its own page](https://sdb.staticdatabase.org/demo/), or read [the source of the demo](https://github.com/queria-io/static-db-builder/tree/main/site/demo).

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

## What it looks like

You write where the data is and how to search it.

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
import { createClient, httpFiles } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { files: httpFiles("/") })

await db.items.byId("001")
await db.items.search("speaker", { where: { category: "audio" } })
```

[Getting started](getting-started.md) builds a search page with a config like this one, from an empty folder to a site you can publish.

## Next steps

- [Getting started](getting-started.md): build a search page from a CSV file
- [Add more kinds of search](more-searches.md): add autocomplete, SQL, and similar items, and change the storage without changing the app
- [Choose an engine](guide/engines.md): which search and file format to use for your data
- [Search a table](guide/tables.md): filter, use any condition, or use SQL
- [Search from your app](guide/apps.md): React, Cloudflare Workers, and Node.js
- [Check search results](guide/check.md): check the expected results on every build
- [Deploy and switch versions](guide/deploy.md): put the index in cloud storage or on a server
- [Update the data on a schedule](guide/schedule.md): rebuild and publish with GitHub Actions
- [Troubleshooting](troubleshooting.md): find the cause of an error or of missing results
- [Design](design.md): how SDB is put together, and what it does and does not cover

## About staticdatabase.org

[staticdatabase.org](https://staticdatabase.org) explains static databases in general, and the [patterns](https://staticdatabase.org/patterns/) they follow. The same maintainer runs that site and develops SDB. SDB is one tool for building static databases, not a standard or a reference implementation.
