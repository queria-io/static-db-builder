# <img src="https://raw.githubusercontent.com/udus122/static-db-builder/main/docs/sdb.svg" alt="" width="36" height="36"> SDB (Static Database Builder)

English | [日本語](README.ja.md)

SDB generates search indexes and typed TypeScript search functions from CSV, Parquet, and other tabular datasets. Host the generated index files on a static site or object storage to query them directly from the browser, Cloudflare Workers, or Node.js—no database server required.

Try the [live demo searching 160,000 artworks](https://sdb.staticdatabase.org/live-demo/).

To start from a working sample project:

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

Node.js 22.18 or later is required.

## Usage

Define your data source and search indexes in `sdb.config.ts`:

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact, prefix } from "static-db-builder/engine/parquet"

export default {
  source: csv("./artworks.csv"),
  indexes: {
    artworks: {
      byId: exact("id"),
      suggest: prefix("title"),
      search: contains("title", { filterBy: "department" }),
    },
  },
}
```

Run `npx sdb build`. It outputs:

- `public/sdb/`: generated index files deployed with your site. Keep out of Git.
- `src/sdb.generated.ts`: typed search client definitions imported by your app. Commit to Git.
- `.sdb/`: local build cache containing a copy of the source data. Keep out of Git and never deploy it.

Query the index from your app using the names defined in your config:

```ts
import { createClient } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search)

await db.artworks.byId(1962)
await db.artworks.suggest("Lamp")
await db.artworks.search("lamp", { where: { department: "Architecture & Design" } })
type Artwork = Rows["artworks"]
```

For [paginated title searches](https://sdb.staticdatabase.org/guides/tables/#paginate-substring-matches), call `db.artworks.search.page("lamp", { limit: 20 })`. By default, candidate lists stay intact. Set `postingRows: "auto"` in `contains()` to choose a batch size at build time, or specify a positive integer. Smaller batches can reduce first-page reads but increase file count. [Run `sdb optimize`](docs/guides/optimize.md) to compare batch sizes on your queries. Pass [`signal` to cancel an earlier search](docs/reference/search.md#cancel-a-search-when-the-input-changes) as the user types.

By default, every column in the dataset is published in the index files. See [Getting started](https://sdb.staticdatabase.org/getting-started/) for restricting columns with `select` and building a deployable search page from scratch.

## Use with an AI agent

Install the SDB skill for agents such as Claude Code, Codex, and Cursor from your project root:

```sh
npx skills add udus122/static-db-builder
```

The English documentation is also bundled in the npm package under `node_modules/static-db-builder/docs/`.

## Documentation

- [Overview](docs/index.md), [Demo](docs/live-demo.md), and [Getting started](docs/getting-started.md)
- Guides: [Engine comparison](docs/guides/engines.md), [String matching, filters, and SQL](docs/guides/tables.md), [Full-text search](docs/guides/articles.md), [Geospatial search](docs/guides/places.md), [Fuzzy search](docs/guides/similar.md), [Vector search](docs/guides/vector.md), [SQL search with SQLite](docs/guides/sqlite.md), [Graph traversal](docs/guides/graph.md), [Data sources and SQL views](docs/guides/sources.md), [App integration](docs/guides/apps.md), [Testing search results](docs/guides/check.md), [Deployment and rollback](docs/guides/deploy.md), [Scheduled updates with GitHub Actions](docs/guides/schedule.md), [Benchmarks](docs/guides/benchmark.md), [Optimizing settings](docs/guides/optimize.md), [Troubleshooting](docs/guides/troubleshooting.md)
- Reference: [Configuration](docs/reference/config.md), [Search functions](docs/reference/search.md), [Client API](docs/reference/client.md), [CLI](docs/reference/cli.md), [Hosts](docs/reference/hosts.md), [Compatibility](docs/reference/compatibility.md), [Plugin development](docs/reference/plugins.md), [Build and check API](docs/reference/scripts.md), [Entry points](docs/reference/entries.md), [Internals and low-level API](docs/reference/internals.md)
- [Design](docs/(developers)/design.md)

See also [examples based on three services](examples/README.md).

## Reading FDL datasets

Install `@queria-io/fdl@0.42` as a dev dependency and pass the dataset URL to [fdl()](docs/reference/config.md). DuckDB reads the Iceberg catalog of the selected version.
