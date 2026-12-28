---
description: Add suggestions while typing, SQL queries, and similar paintings to the page from Getting started.
sidebar:
  label: SQL and vector search
  order: 3
---

# Autocomplete, SQL, and vector search

In this tutorial, you add three kinds of search to the page from [Getting started](getting-started.md).

- Suggest titles while the user types
- Search with conditions in SQL, such as department and year
- Find paintings with a similar size and year

At the end, you reduce how much the SQL search reads.

## 1. Add the searches to the config

Use the project as it is at the end of Getting started. The SQL search uses SQLite, so install it.

```sh
npm install @journeyapps/wa-sqlite
```

Replace `sdb.config.ts` with this.

```ts
// sdb.config.ts
import assert from "node:assert/strict"
import { contains, exact, prefix } from "static-db-builder/engine/parquet"
import { sqlite } from "static-db-builder/engine/sqlite"
import { nearest } from "static-db-builder/engine/vector"
import { local } from "static-db-builder/host/local"
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"
import type { Database } from "./src/sdb.generated.ts"

export default {
  source: views(csv({ moma: "./moma.csv" }), {
    artworks: `
      select ObjectID::integer as id, Title as title, coalesce(Artist, '') as artist, Department as department
      from moma where Title is not null`,
    catalog: `
      select ObjectID::integer as id, Title as title,
        coalesce(Artist, '') as artist, Department as department,
        try_cast(regexp_extract("Date", '\\d{4}') as integer) as year
      from moma where Title is not null`,
    paintings: `
      with sized as (
        select ObjectID::integer as id, Title as title, coalesce(Artist, '') as artist,
          try_cast(regexp_extract("Date", '\\d{4}') as integer) as year,
          "Height (cm)"::double as height, "Width (cm)"::double as width
        from moma where Classification = 'Painting' and Title is not null)
      select id, title, artist, year, [ln(height), ln(width), year / 20]::float[] as features
      from sized where height > 0 and width > 0 and year is not null`,
  }),
  indexes: {
    artworks: {
      byId: exact("id"),
      search: contains("title", { filterBy: "department" }),
    },
    catalog: {
      suggest: prefix("title"),
      sql: sqlite({ indexes: [["department", "year"], ["artist"]] }),
    },
    paintings: {
      byId: exact("id"),
      similar: nearest("features", { metric: "euclidean" }),
    },
  },
  // SQLite and vectors read parts of a file. GitHub Pages and the Vite server can serve them
  host: { ...local(), range: true, maxFile: 100_000_000 },
  check: {
    async expect(db: Database) {
      const artworks = await db.artworks.search("lamp", { where: { department: "Painting & Sculpture" } })
      assert(artworks.some((artwork) => artwork.title === "Cat Lamp"), "Cat Lamp is missing")
    },
  },
}
```

This adds three searches.

- `suggest` searches by the start of the title. Upper and lower case are treated as the same.
- `sql` searches with SQL. In `indexes`, write the columns of the conditions you use often. Here they are the department and year, and the artist.
- `similar` finds the paintings whose `features` are close. Here they are the height, the width, and the year. `ln` is the logarithm. It makes the difference between 10 cm and 20 cm count the same as between 1 m and 2 m.

`suggest` and `sql` are on a new table, `catalog`, which has more columns. The title search still uses `artworks`, so the page does not read more than before.

`sqlite()` and `nearest()` are experimental and may change in any release. They also need a place that can serve part of a file. GitHub Pages can, when you add `range: true` as in `host` above. On Cloudflare Workers, [put the index in R2](guide/deploy.md#use-cloud-storage) and not in the static assets.

Build the index again.

```sh
npx sdb build
```

## 2. Search from Node.js

First, create `open.ts`, which opens the index on your machine.

```ts
// open.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { useWasm } from "static-db-builder/engine/sqlite/client"
import { search } from "./src/sdb.generated.ts"

useWasm(await readFile("node_modules/@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"))

const read = async (path: string) => new Uint8Array(await readFile(`public/${path}`))

export const db = await createClient(search, {
  files: (path) => read(path).then((data) => data.buffer, () => null),
  range: async (path, start, length) => (await read(path)).slice(start, start + length).buffer,
})
```

`files` reads a whole file, and `range` reads part of a file. You need neither when you read from the URL of a site.

### Suggestions

```ts
// suggest.ts
import { db } from "./open.ts"

const artworks = await db.catalog.suggest("starry")
console.log(artworks.map((artwork) => artwork.title))
```

```sh
node suggest.ts
```

```text
[ 'Starry Night', 'Starry Night Variation Number Two' ]
```

### SQL

```ts
// sql.ts
import { db } from "./open.ts"

const rows = await db.catalog.sql(
  "select title, artist, year from catalog where department = ? and year between ? and ? order by year limit 3",
  ["Painting & Sculpture", 1889, 1895],
)
console.log(rows)
```

```sh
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

### Similar paintings

This finds the paintings closest to "The Starry Night" by van Gogh.

```ts
// similar.ts
import { db } from "./open.ts"

const [painting] = await db.paintings.byId(79802) // The Starry Night
const hits = await db.paintings.similar(painting.features.map(Number), { limit: 4 })
console.log(hits.map(({ row }) => `${row.title}, ${row.artist}, ${row.year}`))
```

```sh
node similar.ts
```

```text
[
  'The Starry Night, Vincent van Gogh, 1889',
  'The Olive Trees, Vincent van Gogh, 1889',
  'Dinnertime, Édouard Vuillard, 1889',
  'Opus 217. Against the Enamel of a Background Rhythmic with Beats and Angles, Tones, and Tints, Portrait of M. Félix Fénéon in 1890, Paul Signac, 1890'
]
```

To find things with a similar meaning, put embeddings of text or images in the column, and search in the same way.

## 3. Add suggestions to the page

Replace `src/search.ts` with this. It adds `suggest`.

```ts
// src/search.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, { limit: 20, ...(department && { where: { department } }) })

export const suggest = async (text: string) =>
  text.length < 2 ? [] : db.catalog.suggest(text)
```

Change the search box in `index.html` like this.

```html
<input name="text" type="search" list="titles" placeholder="lamp" aria-label="Title" />
<datalist id="titles"></datalist>
```

In `src/main.ts`, change the first line to the first line below, and add the rest at the end.

```ts
// src/main.ts
import { find, suggest } from "./search.ts"

const titles = document.getElementById("titles")

form.addEventListener("input", async () => {
  const artworks = await suggest(read().text)
  const options = [...new Set(artworks.map(({ title }) => title))].slice(0, 8).map((title) => new Option(title))
  titles?.replaceChildren(...options)
})
```

Run `npm run dev`, and type `starry` in the search box. The titles that start with it appear as suggestions.

## 4. Reduce how much the SQL search reads

Suppose you want to count the works of an artist in each department. The index has only the artist column, so SQLite reads the row of each work to find its department. For an artist with many works, this is a lot to read.

If the index also has the department column, the search should read less. Compare it with the current settings, using `sdb benchmark`.

```ts
// benchmarks/artist.bench.ts
import { readFile } from "node:fs/promises"
import { defineBenchmark } from "static-db-builder/config"
import { sqlite } from "static-db-builder/engine/sqlite"
import { useWasm } from "static-db-builder/engine/sqlite/client"
import type { Database, Rows } from "../src/sdb.generated.ts"

useWasm(await readFile("node_modules/@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"))

const count = "select department, count(*) as n from catalog where artist = ? group by department"

export default defineBenchmark<Rows>({
  search: async (db: Database, artist: string) =>
    (await db.catalog.sql(count, [artist])).map((row) => `${row.department}: ${row.n}`),
  cases: [
    { query: "Pablo Picasso", expected: ["Painting & Sculpture: 72"] },
    { query: "Isamu Noguchi" },
  ],
  candidates: {
    "with-department": {
      catalog: { sql: sqlite({ indexes: [["department", "year"], ["artist", "department"]] }) },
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
current                1/1             1.9 MiB        110
with-department *      1/1           170.2 KiB        6.5

* with-department has the lowest bytes where failed <= current and regressions <= 0. To use it, edit sdb.config.ts:

indexes.catalog.sql
- sqlite({ indexes: [["department", "year"], ["artist"]] })
+ sqlite({ indexes: [["department", "year"], ["artist", "department"]] })
```

Some columns are left out here. The first search now reads 170 KB instead of 1.9 MB, in 6.5 reads instead of 110.

Replace the code in `sdb.config.ts` with the `+` line, and run `npx sdb build`. You do not need to change `sql.ts` or the code of the page.

## Next steps

- [Engine comparison](guide/engines.md): see the other kinds of search
- [Benchmarks](guide/benchmark.md): compare settings on your own data
- [Optimizing settings](guide/optimize.md): let SDB look for faster or cheaper settings
- [App integration](guide/apps.md): use React, or make a search API
