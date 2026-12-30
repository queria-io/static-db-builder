---
description: Query areas containing a coordinate or find the nearest places to a latitude and longitude.
sidebar:
  order: 4
---

# Geospatial search

This guide covers two geospatial query patterns using latitude and longitude:

- [Find the area of a point](#find-the-area-of-a-point): look up which municipality or zone contains a coordinate
- [Find the nearest places](#find-the-nearest-places): list the closest shops or landmarks to a user

## Find the area of a point

Add a `covers()` index on your geometry column. Passing a latitude and longitude returns every area polygon that contains that point:

```ts
import { covers } from "static-db-builder/engine/parquet"

indexes: { areas: { at: covers("geometry") } }
```

```ts
const rows = await db.areas.at({ latitude: 35.6812, longitude: 139.7671 })
```

If the point falls outside all areas, the query returns an empty array. Where areas overlap, all matching rows are returned. The geometry column itself is omitted from query results.

Store GeoJSON `Polygon` or `MultiPolygon` strings in the geometry column using WGS 84 coordinates (`[longitude, latitude]`). With the DuckDB `spatial` extension, you can generate this column via `ST_AsGeoJSON(geometry)::VARCHAR`.

### Details

- A point lying on a shared boundary between two areas belongs to only one of them.
- Rows with a `null` geometry or empty coordinates are not indexed.
- Split polygons that cross the 180th meridian into a `MultiPolygon` at ±180°.
- Because the grid uses Web Mercator projection, latitudes beyond approximately ±85.05° are not supported and return an empty array.
- Polygons are indexed onto a grid whose resolution is controlled by `level` (`1`–`15`, default `15`), as in `covers("geometry", { level: 14 })`. Lower levels produce larger cells—useful for reducing index size when indexing very large areas—while higher levels narrow candidate cells for smaller areas.

## Find the nearest places

SDB does not provide a built-in distance search function, but you can implement exact nearest-neighbor lookup using grid cells:

1. Partition the map into 0.1° grid cells and tag each shop with its cell key.
2. At query time, read only the shops inside cells close enough to contain the top `limit` results, compute exact distances, and sort.

If your dataset is small (a few hundred KB total), it is simpler to load all rows with [`all()`](../reference/search.md) and sort them in memory.

In `sdb.config.ts`, use `views()` to build two tables: `shops` (indexed by cell key) and `cells` (a small summary table of cell bounds and shop counts):

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"
import { all, exact } from "static-db-builder/engine/parquet"

const cell = `floor(lat::double * 10)::integer || '/' || floor(lon::double * 10)::integer`

export default {
  source: views(csv({ list: "./shops.csv" }), {
    shops: `select ${cell} as cell, shop_id::integer as id, name, lat::double as lat, lon::double as lon from list`,
    cells: `
      select ${cell} as cell, count(*)::integer as shops,
        min(lat::double) as south, max(lat::double) as north,
        min(lon::double) as west, max(lon::double) as east
      from list group by all`,
  }),
  indexes: { shops: { byCell: exact("cell") }, cells: { all: all() } },
}
```

At query time, the client loads `cells` and bounds the possible distance to any shop inside each cell between `min` and `max` (using the cell's center and bounding radius). Sorting cells by `max` lets us find the cutoff cell where cumulative shop count reaches `limit`; any cell whose `min` exceeds that cutoff's `max` cannot contain a closer shop and is skipped. Finally, `db.shops.byCell.many(...)` fetches the shops from all surviving candidate cells in a single batched lookup:

```ts
// src/nearby.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

/** Great-circle distance in meters between two WGS 84 points. */
const distance = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const [a, b, c, d] = [lat1, lon1, lat2, lon2].map((degrees) => (degrees * Math.PI) / 180)
  const h = Math.sin((c - a) / 2) ** 2 + Math.cos(a) * Math.cos(c) * Math.sin((d - b) / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(Math.min(1, h)))
}

export const nearby = async (lat: number, lon: number, limit = 20) => {
  // Bound the distance from (lat, lon) to every shop in each cell between min and max
  const cells = (await db.cells.all())
    .map(({ cell, shops, south, north, west, east }) => {
      const middle = [(south + north) / 2, (west + east) / 2] as const
      const corners = [distance(...middle, south, west), distance(...middle, north, west)]
      const radius = Math.max(...corners) + 1
      const center = distance(lat, lon, ...middle)
      return { cell, shops, min: center - radius, max: center + radius }
    })
    .sort((a, b) => a.max - b.max)
  // Find the first cell where cumulative shop count reaches limit, and prune cells starting farther away
  let found = 0
  const last = cells.find(({ shops }) => (found += shops) >= limit)
  const near = cells.filter(({ min }) => !last || min <= last.max)
  const shops = await db.shops.byCell.many(near.map(({ cell }) => cell))
  return shops
    .map((shop) => ({ ...shop, meters: distance(lat, lon, shop.lat, shop.lon) }))
    .sort((a, b) => a.meters - b.meters)
    .slice(0, limit)
}
```

This pruning strategy guarantees exact results even when the nearest shops are far away.

- Filter out rows missing coordinates in the SQL view using `where lat is not null and lon is not null`.
- Larger cells reduce the number of reads at the cost of reading more rows per cell. To switch to 0.2° cells, change `* 10` to `* 5` in `sdb.config.ts`—no app changes are required.
- The snippet runs directly in browsers. To run it in Node.js, pass a custom `files` loader to `createClient()`, as shown in `try.ts` in [Search API on Node.js](apps.md#search-api-on-nodejs).
