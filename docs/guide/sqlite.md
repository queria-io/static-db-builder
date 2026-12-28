---
description: Search a large table with SQL conditions, and read only part of the data.
sidebar:
  order: 6
---

# SQL search with SQLite

With `sqlite()`, users can combine conditions freely on a large table, and each search reads only part of the data. For a small table, use [`query()` or `sql()`](tables.md#search-with-any-condition), which need no such setup.

`sqlite()` is experimental and may change in any release.

## Search with SQL

This example searches 160,000 artworks by department and year. Install SQLite, and download the data.

```sh
npm install static-db-builder @journeyapps/wa-sqlite
curl -L -o moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/6aa8da0a95e87ca67ed248577bf102a5c33afb40/Artworks.csv
```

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

- In `indexes`, write the columns of the conditions you use often. Here they are the department and year, and the artist.
- `range: true` means that the place you publish to can serve part of a file. GitHub Pages can. On Cloudflare Workers, [put the index in R2](deploy.md#use-cloud-storage) and not in the static assets.

Pass values from users in place of `?`.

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

`files` reads a whole file, and `range` reads part of a file. You need neither when you read from the URL of a site.

```sh
npx sdb build
node sql.ts
```

```text
[
  {
    title: 'Portrait of Meijer de Haan',
    artist: 'Paul Gauguin',
    year: 1889
  },
  { title: 'Dinnertime', artist: 'Édouard Vuillard', year: 1889 },
  {
    title: 'Portrait of Joseph Roulin',
    artist: 'Vincent van Gogh',
    year: 1889
  }
]
```

## Reduce how much a search reads

Suppose you want to count the works of an artist in each department. The index has only the artist column, so SQLite reads the row of each work to find its department. For an artist with many works, this is a lot to read.

If the index also has the department column, the search should read less. Compare it with the current settings, using [`sdb benchmark`](benchmark.md).

```ts
// benchmarks/artist.bench.ts
import { readFile } from "node:fs/promises"
import { defineBenchmark } from "static-db-builder/config"
import { sqlite } from "static-db-builder/engine/sqlite"
import { useWasm } from "static-db-builder/engine/sqlite/client"
import type { Database, Rows } from "../src/sdb.generated.ts"

useWasm(await readFile("node_modules/@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"))

const count = "select department, count(*) as n from artworks where artist = ? group by department"

export default defineBenchmark<Rows>({
  search: async (db: Database, artist: string) =>
    (await db.artworks.sql(count, [artist])).map((row) => `${row.department}: ${row.n}`),
  cases: [
    { query: "Pablo Picasso", expected: ["Painting & Sculpture: 72"] },
    { query: "Isamu Noguchi" },
  ],
  candidates: {
    "with-department": {
      artworks: { sql: sqlite({ indexes: [["department", "year"], ["artist", "department"]] }) },
    },
  },
  pick: { require: { regressions: 0 }, minimize: "bytes" },
})
```

```sh
npx sdb benchmark artist
```

```text
                   Correct  ...  First search  ...  Reads
current                1/1             1.6 MiB         96
with-department *      1/1           120.0 KiB        5.5

* with-department has the lowest bytes where failed <= current and regressions <= 0. To use it, edit sdb.config.ts:

indexes.artworks.sql
- sqlite({ indexes: [["department", "year"], ["artist"]] })
+ sqlite({ indexes: [["department", "year"], ["artist", "department"]] })
```

Some columns are left out here. The first search now reads 120 KB instead of 1.6 MB, in 5.5 reads instead of 96.

Replace the code in `sdb.config.ts` with the `+` line, and run `npx sdb build`. You do not need to change `sql.ts`.

[Query a table with SQL](../reference/search.md#query-a-table-with-sql) covers the setup for Cloudflare Workers, the limits, and the speed.
