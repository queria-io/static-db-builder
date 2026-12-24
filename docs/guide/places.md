---
description: Use covers() to find the areas that contain a latitude and longitude.
sidebar:
  order: 3
---

# Search by location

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
