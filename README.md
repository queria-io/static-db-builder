# <img src="https://raw.githubusercontent.com/queria-io/static-db-builder/main/docs/sdb.svg" alt="" width="36" height="36"> SDB (Static Database Builder)

English | [日本語](README.ja.md)

SDB builds search indexes from CSV, Parquet, or [FDL](https://fdl.queria.io) tables, and generates the code your app uses to search them. The indexes are static files, so you can serve them from a static site or cloud storage without running a database server.

To build a search page from an empty folder, follow [Getting started](https://sdb.staticdatabase.org/getting-started/).

```sh
npm install static-db-builder
```

The build needs Node.js 22.18 or later. The package also installs DuckDB, which SDB uses at build time. `static-db-builder/client` does not load DuckDB, so it stays out of your app bundle.

## Usage

In `sdb.config.ts`, set the location of your data and define the searches you need.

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

- `public/sdb/`: the search index, which you serve with your site. Add it to `.gitignore`.
- `src/sdb.generated.ts`: the column types and the list of searches, which your app imports. Commit this file to Git.
- `.sdb/`: a copy of the source data that the build reads, with every column. Add it to `.gitignore`, and do not deploy it.

```ts
import { createClient } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search)

await db.items.byId("001")
await db.items.suggest("Water")
await db.items.search("speaker", { where: { category: "audio" } })
type Item = Rows["items"]
```

## Use with an AI agent

A skill tells agents such as Claude Code, Codex, and Cursor how to add a search with SDB. Install it in your project:

```sh
npx skills add queria-io/static-db-builder
```

The docs are also in the npm package, under `node_modules/static-db-builder/docs/`, so an agent reads the ones for the version you use.

## Documentation

- [Overview](docs/index.md) and [Getting started](docs/getting-started.md), a tutorial that builds a search page. [Add more kinds of search](docs/more-searches.md) continues from it
- Guides: [Choose an engine](docs/guide/engines.md), [Search a table](docs/guide/tables.md), [Find similar strings](docs/guide/similar.md), [Search by location](docs/guide/places.md), [Search articles](docs/guide/articles.md), [Traverse a graph](docs/guide/graph.md), [Search from your app](docs/guide/apps.md), [Check search results](docs/guide/check.md), [Compare search settings](docs/guide/benchmark.md), [Find better settings for your workload](docs/guide/optimize.md), [Deploy and switch versions](docs/guide/deploy.md), [Update the data on a schedule](docs/guide/schedule.md)
- [Troubleshooting](docs/troubleshooting.md)
- Reference: [Configuration](docs/reference/config.md), [Search functions](docs/reference/search.md), [Client](docs/reference/client.md), [CLI](docs/reference/cli.md), [Hosts](docs/reference/hosts.md), [Writing plugins](docs/reference/plugins.md), [Build and check from scripts](docs/reference/scripts.md), [Entry points](docs/reference/entries.md), [Internals and the low-level API](docs/reference/internals.md), [Compatibility](docs/reference/compatibility.md)
- [Design](docs/design.md)

There are also [examples based on three services](examples/README.md).
