# <img src="https://raw.githubusercontent.com/udus122/static-db-builder/main/docs/sdb.svg" alt="" width="36" height="36"> SDB (Static Database Builder)

English | [日本語](README.ja.md)

SDB is a library that makes data such as CSV files searchable from websites and apps. It does not use a database server.

You build search files from your data and put them on your site. For each search, your app reads only the files it needs. Try it in the [demo that searches 160,000 artworks](https://sdb.staticdatabase.org/live-demo/).

To start with a page that searches sample data:

```sh
npx static-db-builder init my-search
cd my-search
npm install
npm run dev
```

To add SDB to an existing project:

```sh
npm install static-db-builder
```

You need Node.js 22.18 or later.

SSTable reads use `fzstd` by default. On runtimes that support `zstdDecompressSync` in `node:zlib`, pass `--conditions=sdb-native-zstd` to Node.js or add `sdb-native-zstd` to your bundler’s resolution conditions to opt into native decoding. Existing files work without a rebuild. Keep the default for browsers.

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

- [Overview](docs/index.md) and [Getting started](docs/getting-started.md), a tutorial that builds a search page
- Guides: [Engine comparison](docs/guides/engines.md), [String matching, filters, and SQL](docs/guides/tables.md), [Fuzzy search](docs/guides/similar.md), [Vector search](docs/guides/vector.md), [SQL search with SQLite](docs/guides/sqlite.md), [Geospatial search](docs/guides/places.md), [Full-text search](docs/guides/articles.md), [Graph traversal](docs/guides/graph.md), [App integration](docs/guides/apps.md), [Testing search results](docs/guides/check.md), [Benchmarks](docs/guides/benchmark.md), [Optimizing settings](docs/guides/optimize.md), [Deployment and rollback](docs/guides/deploy.md), [Scheduled updates with GitHub Actions](docs/guides/schedule.md), [Troubleshooting](docs/guides/troubleshooting.md)
- Reference: [Configuration](docs/reference/config.md), [Search functions](docs/reference/search.md), [Client API](docs/reference/client.md), [CLI](docs/reference/cli.md), [Hosts](docs/reference/hosts.md), [Plugin development](docs/reference/plugins.md), [Build and check API](docs/reference/scripts.md), [Entry points](docs/reference/entries.md), [Internals and low-level API](docs/reference/internals.md), [Compatibility](docs/reference/compatibility.md)
- [Design](docs/design.md)

There are also [examples based on three services](examples/README.md).
