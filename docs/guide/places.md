---
description: Use a latitude and longitude to find the areas that contain a point, or the places near it.
sidebar:
  order: 3
---

# Search by location

This guide explains two searches that use a latitude and longitude.

- [Find the area of a point](#find-the-area-of-a-point): look up which city a point is in
- [Find the nearest places](#find-the-nearest-places): list the shops near the user

## Find the area of a point

Add `covers()` to the column that holds the shapes of the areas. Pass a latitude and longitude, and you get the rows of the areas that contain the point.

```ts
import { covers } from "static-db-builder/engine/parquet"

indexes: { areas: { at: covers("geometry") } }
```

```ts
const rows = await db.areas.at({ latitude: 35.6812, longitude: 139.7671 })
```

For a point outside every area, the result is an empty array. Where areas overlap, you get several rows. The results do not include the shape column.

Put a GeoJSON `Polygon` or `MultiPolygon` in the shape column, as text. Coordinates are WGS 84, longitude first. With the DuckDB `spatial` extension, you can make this value with `ST_AsGeoJSON(geometry)::VARCHAR`.

### Details

- A point on the border of two areas belongs to only one of them.
- Rows with an empty shape, and areas without coordinates, cannot be found.
- If an area crosses the 180th meridian, split it there into a `MultiPolygon`.
- Points beyond about ±85.05 degrees of latitude are not supported. The result is an empty array.
- Coordinates are rounded to about 1 cm.
- Areas are split along the same grid as map tiles, and one search reads one file. Set the size of the grid from 1 to 15, as in `covers("geometry", { level: 14 })`. The default is 15, where a cell is about 1 km square near Tokyo. A smaller number makes larger cells, and each cell has more boundaries.

## Find the nearest places

SDB has no function that searches by distance. You can do it like this:

1. Divide the map into cells of 0.1 degrees, and give each shop the name of its cell.
2. When you search, read only the shops in the cells near the point, calculate the distances, and sort.

If you have few shops, and all the rows together are only a few hundred KB, it is simpler to read them all with [`all()`](../reference/search.md) and sort them.

The config makes a table of the shops with the names of their cells, and a table that lists the cells.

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

The app first reads the list of cells. Then it picks the cells that can hold the 20 nearest shops, and reads only the shops in them.

```ts
// src/nearby.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

/** Meters between two points. */
const distance = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const [a, b, c, d] = [lat1, lon1, lat2, lon2].map((degrees) => (degrees * Math.PI) / 180)
  const h = Math.sin((c - a) / 2) ** 2 + Math.cos(a) * Math.cos(c) * Math.sin((d - b) / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(Math.min(1, h)))
}

export const nearby = async (lat: number, lon: number, limit = 20) => {
  // The distance to the shops of a cell is between min and max
  const cells = (await db.cells.all())
    .map(({ cell, shops, south, north, west, east }) => {
      const middle = [(south + north) / 2, (west + east) / 2] as const
      const corners = [distance(...middle, south, west), distance(...middle, north, west)]
      const radius = Math.max(...corners) + 1
      const center = distance(lat, lon, ...middle)
      return { cell, shops, min: center - radius, max: center + radius }
    })
    .sort((a, b) => a.max - b.max)
  // The nearest cells that have enough shops. A cell that starts farther away cannot have a nearer one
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

The results are correct even when every shop is far away. With 30,000 shops in Japan, the median search read 9 files and 150 KB, and the largest read 27 files and 290 KB.

- If some rows have no latitude or longitude, leave them out with `where lat is not null`.
- With larger cells, a search reads fewer files and more rows. For cells of 0.2 degrees, change `* 10` in the config to `* 5`. The app does not change.
- This code runs in a browser. To try it in Node.js, pass `files` to `createClient`, as `try.ts` in [Getting started](../getting-started.md#5-search-from-nodejs) does.
