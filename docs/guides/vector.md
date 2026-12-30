---
description: Find rows with the closest numeric vectors or embeddings using nearest().
sidebar:
  order: 6
---

# Vector search

`nearest()` finds the rows whose numeric vector is closest to a query vector. Store float embeddings of text or images to build semantic search—using the default `metric: "cosine"`, where `distance` is cosine distance (`1 - cosine similarity`)—or store numeric feature vectors with `metric: "euclidean"`.

`nearest()` is experimental and may change in any release. It requires a host that supports HTTP Range requests.

## Quick self-contained demo

To try `nearest()` without setting up an embedding model, this example builds a 3-dimensional feature vector from painting dimensions and creation year using the MoMA collection dataset:

```sh
npm install static-db-builder
curl -fL -o moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/6aa8da0a95e87ca67ed248577bf102a5c33afb40/Artworks.csv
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

- `features` stores log-scaled dimensions (`ln(height)`, `ln(width)`) alongside the scaled year so relative size differences carry equal weight across small and large canvases.
- `range: true` declares that the target host supports HTTP Range requests (such as GitHub Pages, S3, GCS, or R2). On Cloudflare Workers, host the index in [R2](deploy.md#use-cloud-storage) rather than static assets.
- `maxFile: 100_000_000` raises the per-file size limit above the 25 MiB default of `local()` so the vector file fits.

## Query the vector index

The script below looks up van Gogh's *The Starry Night* by ID and queries the 3 nearest paintings. Each hit has the shape `{ row, distance }`:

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
// Convert the typed list returned from Parquet into plain JS numbers
const hits = await db.paintings.similar(painting.features.map(Number), { limit: 3 })
console.log(hits.map(({ row, distance }) => `${row.title}, ${row.artist}, ${row.year} (${distance.toFixed(3)})`))
```

Build the index and run the script:

```sh
npx sdb build
node similar.ts
```

```text
[
  'The Starry Night, Vincent van Gogh, 1889 (0.000)',
  'The Olive Trees, Vincent van Gogh, 1889 (0.014)',
  'Dinnertime, Édouard Vuillard, 1889 (0.072)'
]
```

The query painting itself comes first at distance `0`.

## Usage in the browser and semantic search

- **Browser clients**: When reading from a hosted URL, pass `createClient(search, { from: "https://..." })` (or omit `from` for the same origin). The client issues HTTP Range requests automatically—no custom `files` or `range` callbacks are needed.
- **Semantic search with embeddings**: Store fixed-length `float[]` embeddings in your source table and omit `metric` (or set `metric: "cosine"`). At query time, embed the user's input using the same model that generated the indexed vectors and pass the resulting array to `nearest()`.

Note that the first vector query downloads all vectors to score them in memory. See [Find the nearest vectors](../reference/search.md#find-the-nearest-vectors) for limits, validation rules, and read volume details.
