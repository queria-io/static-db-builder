# <img src="https://raw.githubusercontent.com/udus122/static-db-builder/main/docs/sdb.svg" alt="" width="36" height="36"> SDB (Static Database Builder)

English | [日本語](README.ja.md)

SDB is a library that makes data such as CSV files searchable from websites and apps. It does not use a database server.

You build search files from your data and put them on your site. For each search, your app reads only the files it needs. Try it in the [demo that searches 160,000 artworks](https://sdb.staticdatabase.org/live-demo/).

```sh
npm install static-db-builder
```

You need Node.js 22.18 or later.

## Usage

In the config file `sdb.config.ts`, write where the data is and which searches you want.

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

Run `npx sdb build`. It creates these:

- `public/sdb/`: the search files, called the index. Publish them with your site. Keep them out of Git.
- `src/sdb.generated.ts`: the code that your app uses to call the searches. Commit it to Git.
- `.sdb/`: a copy of the source data for the build. Keep it out of Git, and do not publish it.

In your app, call the searches by the names in the config.

```ts
import { createClient } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search)

await db.items.byId("001")
await db.items.suggest("Water")
await db.items.search("speaker", { where: { category: "audio" } })
type Item = Rows["items"] // the type of one row
```

Every column of the data is published. [Getting started](https://sdb.staticdatabase.org/getting-started/) shows how to choose the columns, and builds a search page from an empty folder to a site you can publish.

## Use with an AI agent

A skill teaches agents such as Claude Code, Codex, and Cursor to use SDB. Run this in the folder of your project:

```sh
npx skills add udus122/static-db-builder
```

The docs are also in the npm package, under `node_modules/static-db-builder/docs/`.

## Documentation

- [Overview](docs/index.md) and [Getting started](docs/getting-started.md), a tutorial that builds a search page. [Add more kinds of search](docs/more-searches.md) continues from it
- Guides: [Choose an engine](docs/guide/engines.md), [Search a table](docs/guide/tables.md), [Find similar strings](docs/guide/similar.md), [Search by location](docs/guide/places.md), [Search articles](docs/guide/articles.md), [Traverse a graph](docs/guide/graph.md), [Search from your app](docs/guide/apps.md), [Check search results](docs/guide/check.md), [Compare search settings](docs/guide/benchmark.md), [Find better settings for your workload](docs/guide/optimize.md), [Deploy and switch versions](docs/guide/deploy.md), [Update the data on a schedule](docs/guide/schedule.md)
- [Troubleshooting](docs/troubleshooting.md)
- Reference: [Configuration](docs/reference/config.md), [Search functions](docs/reference/search.md), [Client](docs/reference/client.md), [CLI](docs/reference/cli.md), [Hosts](docs/reference/hosts.md), [Writing plugins](docs/reference/plugins.md), [Build and check from scripts](docs/reference/scripts.md), [Entry points](docs/reference/entries.md), [Internals and the low-level API](docs/reference/internals.md), [Compatibility](docs/reference/compatibility.md)
- [Design](docs/design.md)

There are also [examples based on three services](examples/README.md).
