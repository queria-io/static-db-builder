---
description: Run arbitrary SQL queries against a large static table by reading only the required SQLite pages via HTTP Range requests.
sidebar:
  order: 7
---

# SQL search with SQLite

Use `sqlite()` to run arbitrary SQL queries on tables too large to download in full. SDB compiles your table into a single SQLite database file, and the client fetches only the pages needed for each query over HTTP Range requests. For small tables, prefer [`query()` or `sql()`](tables.md#search-with-any-condition), which require less setup.

`sqlite()` is experimental and may change in any release. It requires hosting that supports HTTP Range requests.

## Search with SQL

This walkthrough indexes 160,000 artworks from the MoMA collection so you can query by department, artist, and year. Install `@journeyapps/wa-sqlite` alongside SDB and download the CSV:

```sh
npm install static-db-builder @journeyapps/wa-sqlite
curl -fL -o moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/6aa8da0a95e87ca67ed248577bf102a5c33afb40/Artworks.csv
```

Configure `sqlite()` in `sdb.config.ts`, declaring SQLite indexes for your frequent `WHERE` and `ORDER BY` columns:

```ts
// sdb.config.ts
import { sqlite } from "static-db-builder/engine/sqlite"
import { local } from "static-db-builder/host/local"
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"

export default {
  source: views(csv({ moma: "./moma.csv" }), {
    artworks: `
      select ObjectID::integer as id, Title as title,
        coalesce(Artist, '') as artist, Department as department,
        try_cast(regexp_extract("Date", '\\d{4}') as integer) as year
      from moma where Title is not null`,
  }),
  indexes: {
    artworks: { sql: sqlite({ indexes: [["department", "year"], ["artist"]] }) },
  },
  host: { ...local(), range: true, maxFile: 100_000_000 },
}
```

- `indexes` creates B-tree indexes inside the SQLite file. Put your most frequent filter index first—SDB orders table rows by that index to keep matching pages adjacent.
- `range: true` enables HTTP Range-based engines on `local()` (for hosts such as GitHub Pages). When deploying on Cloudflare Workers, store the database in [R2](deploy.md#use-cloud-storage) instead of static assets.
- `maxFile: 100_000_000` raises `local()`'s default 25 MiB per-file limit so the single SQLite file can be written.

Always bind user-supplied parameters using `?` placeholders rather than interpolating them into SQL:

```ts
// sql.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { useWasm } from "static-db-builder/engine/sqlite/client"
import { search } from "./src/sdb.generated.ts"

useWasm(await readFile("node_modules/@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"))

const read = async (path: string) => new Uint8Array(await readFile(`public/${path}`))
const db = await createClient(search, {
  files: (path) => read(path).then((data) => data.buffer, () => null),
  range: async (path, start, length) => (await read(path)).slice(start, start + length).buffer,
})

const rows = await db.artworks.sql(
  "select title, artist, year from artworks where department = ? and year between ? and ? order by year limit 3",
  ["Painting & Sculpture", 1889, 1895],
)
console.log(rows)
```

Build the database and run the query:

```sh
npx sdb build
node sql.ts
```

```text
[
  { title: 'Portrait of Meijer de Haan', artist: 'Paul Gauguin', year: 1889 },
  { title: 'Dinnertime', artist: 'Édouard Vuillard', year: 1889 },
  { title: 'Portrait of Joseph Roulin', artist: 'Vincent van Gogh', year: 1889 }
]
```

### Browser usage

In a browser app loading from a static URL, omit the custom `files` and `range` loaders—`createClient(search, { from: "https://..." })` (or `createClient(search)` on the same origin) sends HTTP Range requests automatically.

You normally do not need to call `useWasm()` in the browser. If your bundler cannot locate `wa-sqlite-async.wasm` automatically, fetch the `.wasm` asset and register its bytes before the first query:

```ts
import { useWasm } from "static-db-builder/engine/sqlite/client"

useWasm(await (await fetch("/wa-sqlite-async.wasm")).arrayBuffer())
```

## Cutting read volume with covering indexes

Because each query reads SQLite pages over the network (and stops if it exceeds the default `maxReadBytes` limit of 4 MiB), designing the right SQLite indexes has a dramatic effect on bandwidth and latency.

Consider counting artworks per department for a given artist:

```sql
select department, count(*) as n
from artworks
where artist = ?
group by department
```

With `indexes: [["department", "year"], ["artist"]]`, SQLite finds matching rows via the `artist` index, then jumps to the table heap for every artwork to read `department`. For prolific artists, that scatters reads across dozens of pages.

Adding `department` to the index turns it into a **covering index**—SQLite satisfies the entire query from the index B-tree without touching table rows at all:

```diff
  indexes: {
-   artworks: { sql: sqlite({ indexes: [["department", "year"], ["artist"]] }) },
+   artworks: { sql: sqlite({ indexes: [["department", "year"], ["artist", "department"]] }) },
  },
```

Measured across two artist queries (*Pablo Picasso* and *Isamu Noguchi*) with [`sdb benchmark`](benchmark.md):

| Index configuration | First query read volume (avg.) | Reads (avg.) |
|---|---|---|
| `["artist"]` | 1.6 MiB | 96 |
| `["artist", "department"]` (covering) | 120.0 KiB | 5.5 |

After updating `indexes` in `sdb.config.ts`, run `npx sdb build`—your query code does not need to change.

To compare index candidates systematically against your own queries, see [Benchmarking](benchmark.md). For Cloudflare Workers setup, type rules, and `maxReadBytes` options, see [Query a table with SQL](../reference/search.md#query-a-table-with-sql).
