---
description: Find the rows whose numbers or embeddings are closest to the input.
sidebar:
  order: 5
---

# Vector search

`nearest()` finds the rows whose vector (a list of numbers) is closest to the input. With embeddings of text or images in the column, it finds things with a similar meaning.

`nearest()` is experimental and may change in any release.

This example finds paintings with a similar size and year. Download the data.

```sh
npm install static-db-builder
curl -L -o moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/6aa8da0a95e87ca67ed248577bf102a5c33afb40/Artworks.csv
```

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/parquet"
import { nearest } from "static-db-builder/engine/vector"
import { local } from "static-db-builder/host/local"
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"

export default {
  source: views(csv({ moma: "./moma.csv" }), {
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
    paintings: { byId: exact("id"), similar: nearest("features", { metric: "euclidean" }) },
  },
  host: { ...local(), range: true, maxFile: 100_000_000 },
}
```

- `features` is the vector. It holds the height, the width, and the year. `ln` is the logarithm. It makes the difference between 10 cm and 20 cm count the same as between 1 m and 2 m.
- `range: true` means that the place you publish to can serve part of a file. GitHub Pages can. On Cloudflare Workers, [put the index in R2](deploy.md#use-cloud-storage) and not in the static assets.

Find the paintings closest to "The Starry Night" by van Gogh.

```ts
// similar.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

const read = async (path: string) => new Uint8Array(await readFile(`public/${path}`))
const db = await createClient(search, {
  files: (path) => read(path).then((data) => data.buffer, () => null),
  range: async (path, start, length) => (await read(path)).slice(start, start + length).buffer,
})

const [painting] = await db.paintings.byId(79802) // The Starry Night
const hits = await db.paintings.similar(painting.features.map(Number), { limit: 3 })
console.log(hits.map(({ row }) => `${row.title}, ${row.artist}, ${row.year}`))
```

`files` reads a whole file, and `range` reads part of a file. You need neither when you read from the URL of a site.

```sh
npx sdb build
node similar.ts
```

```text
[
  'The Starry Night, Vincent van Gogh, 1889',
  'The Olive Trees, Vincent van Gogh, 1889',
  'Dinnertime, Édouard Vuillard, 1889'
]
```

The painting itself comes first.

To search by meaning, make the embedding of the input in your app, with the same model that made the column.

[Find the nearest vectors](../reference/search.md#find-the-nearest-vectors) covers the settings, the limits, and how much a search reads.
