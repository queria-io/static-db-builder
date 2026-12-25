---
description: Add autocomplete, SQL, and similar items to one index, and change how the data is stored without changing your app.
sidebar:
  order: 3
---

# Add more kinds of search

The page from [Getting started](getting-started.md) searches titles. In this tutorial, you add three more kinds of search to the same data: autocomplete, SQL, and similar paintings. Each one needs a different file format, but you add them all in `sdb.config.ts` and call them all from the same `db`. Then you change how the files are stored, and the app stays as it is.

## 1. Add the searches to the config

SQL runs on SQLite, which you install in the app. Start from the finished project of the first tutorial.

```sh
npm install @journeyapps/wa-sqlite
```

Replace `sdb.config.ts`.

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
      select ObjectID::integer as id, Title as title, lower(Title) as title_key,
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
      search: contains("title", { filterBy: "department", normalize: ["nfkc", "lowercase"] }),
    },
    catalog: {
      suggest: prefix("title_key"),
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

- The new searches go on a second table, `catalog`, with more columns. The title search stays on `artworks`, so the files that the page reads do not grow.
- `suggest` finds titles by their start. `prefix` tells uppercase from lowercase, so the SQL adds the column `title_key` in lowercase.
- `sql` lets the app write the conditions. The two indexes are for queries by department and year, and by artist.
- `similar` finds the paintings whose `features` are nearest. Here they are the height, the width, and the year. `ln` makes the difference between 10 and 20 cm count as much as between 1 and 2 m. To search by meaning, use an embedding of the text or the image as the column instead.

`sqlite()` and `nearest()` are experimental and can change in any release. They need a host that serves parts of a file. Cloudflare Workers static assets do not, so [use R2](guide/deploy.md#use-cloud-storage) there.

The new columns change the generated types, so accept them with `--update`.

```sh
npx sdb build --update
```

## 2. Call them from the app

Create `open.ts`, which opens the index from your disk. `range` returns part of a file.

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

### Autocomplete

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

The searches use Parquet, SQLite, and a file of vectors. In your code, they are functions of one `db`, with types from the same config. All of them read the same version of the data, because SDB builds and switches their files together. The same calls work in the page, where `db` is created with `httpFiles` and `httpRange`.

## 3. Add autocomplete to the page

Replace `src/search.ts`. It adds `suggest`, and passes `range` because the config now has searches that read parts of a file.

```ts
// src/search.ts
import { createClient, httpFiles, httpRange } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { files: httpFiles("/"), range: httpRange("/") })

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, department ? { where: { department } } : {})

export const suggest = async (text: string) =>
  text.length < 2 ? [] : db.catalog.suggest(text.toLowerCase())
```

Give the search box a list of candidates in `index.html`.

```html
<input name="text" type="search" list="titles" placeholder="lamp" aria-label="Title" />
<datalist id="titles"></datalist>
```

In `src/main.ts`, change the first line to import `suggest`, and add the rest at the end.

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

Run `npm run dev` and type `starry`. The browser offers the titles that start with it.

## 4. Change the storage, not the app

Suppose visitors begin to ask how many works each artist has in each department. The index on `artist` finds the rows, but SQLite then reads each row to get its department. For an artist with many works, that is a lot to read. Would an index that also holds the department read less? Measure it. In a benchmark, you write only what changes.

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
current                0/1           546.2 KiB         27
with-department *      1/1           154.2 KiB        5.5

current: 1 cases failed, such as: The query read more than 4194304 bytes of catalog. Add an index for its conditions, or raise maxReadBytes

* with-department has the lowest bytes where failed <= current and regressions <= 0. To use it, edit sdb.config.ts:

indexes.catalog.sql
- sqlite({ indexes: [["department", "year"], ["artist"]] })
+ sqlite({ indexes: [["department", "year"], ["artist", "department"]] })
```

Some columns are left out here. With the current setting, the query for Pablo Picasso, who has 1,408 works in the data, stops at the limit of 4 MiB for one query. With the department in the index, it gives the expected answer, and the first search reads 154 KB.

Copy the line with `+` into `sdb.config.ts` and run `npx sdb build`. SDB writes the new files. `sql.ts`, `open.ts`, and the page need no change, and `check` runs again on the new files.

## What SDB takes care of

| What changes | What you do | What SDB does |
|---|---|---|
| The data grows from 6 artworks to 160,000 | Run `sdb build` | Splits the title search again, from a few files to about 2,000 |
| You need another kind of search | Add a line to `indexes` | Writes the files in the format of that search, and adds a typed function to `db` |
| Visitors search in a different way | Compare settings with `sdb benchmark`, or let `sdb optimize` suggest them | Builds each setting, measures the files, bytes, and round trips, and shows the line to change |
| You move to other storage | Change `host`, and the URL in the app | Fits the files to the limits of the new host, uploads them, and switches versions |

In none of these cases do you choose file names, split files, or write code that finds them.

## Next steps

- Choose among all kinds of search: [Choose an engine](guide/engines.md).
- Compare settings for your own queries: [Compare search settings](guide/benchmark.md).
- Let SDB find the settings: [Find better settings for your workload](guide/optimize.md).
- Use the searches in React or in an API: [Search from your app](guide/apps.md).
