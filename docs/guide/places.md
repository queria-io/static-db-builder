---
description: Find the areas that contain a point, and the places nearest to it.
sidebar:
  order: 4
---

# Search by location

This guide shows how to find the [areas that contain a point](#find-the-area-of-a-point), and the [places nearest to it](#find-the-nearest-places).

## Find the area of a point

`covers()` takes a latitude and longitude and returns the rows of the areas that contain that point. For example, you can look up the city of a point from city boundaries.

```ts
import { covers } from "static-db-builder/engine/parquet"

indexes: { areas: { at: covers("geometry") } }
```

```ts
const rows = await db.areas.at({ latitude: 35.6812, longitude: 139.7671 })
```

- The column holds a GeoJSON `Polygon` or `MultiPolygon` as a string. Coordinates are WGS 84, longitude first. With the DuckDB `spatial` extension, `ST_AsGeoJSON(geometry)::VARCHAR` creates this value.
- The returned rows do not include the shape column. The result is an empty array when no area contains the point, and several rows when areas overlap. A point on a border shared by two areas belongs to only one of them. Rows whose shape is NULL, and empty areas without coordinates, are left out of the index.
- Areas are cut along the same grid as map tiles, and one search reads one file. Set the grid level from 1 to 15, as in `covers("geometry", { level: 14 })`. The default is 15, where a cell is about 1 km square near Tokyo. A lower level cuts areas into fewer pieces but puts more boundaries in each cell.
- Coordinates are rounded to about 1 cm. Split areas that cross the 180th meridian into a `MultiPolygon` at 180 degrees. Points beyond about ±85.05 degrees of latitude are not supported and return an empty array.

## Find the nearest places

To list the shops near a visitor, group them into cells of 0.1 degrees and look up the cells around the point. SDB has no search function for this, so the app chooses the cells. The config makes a table of the shops with the name of their cell, and a small table of the cells.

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

The app reads the table of cells once, works out which cells can hold the 20 nearest shops, and reads only those.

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

- This code runs in a browser. To try it in Node.js, pass `files` to `createClient`, as `try.ts` in [Getting started](../getting-started.md#5-search-from-nodejs) does.
- The result is exact, also for a point far from every shop. With 30,000 shops in Japan, a call read 9 files and 150 KB at the median, and at most 27 files and 290 KB.
- Rows without a latitude or longitude are not in any cell. Leave them out with `where lat is not null`.
- With larger cells, a call reads fewer files but more rows. Change `* 10` in the config, as in `* 5` for cells of 0.2 degrees. The app does not change.
- If all rows are only a few hundred kilobytes, it is simpler to read them with [`all()`](../reference/search.md) and sort them.
