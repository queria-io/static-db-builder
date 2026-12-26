import { invalid, withoutOptions } from "../../../core/errors.js";
import { copyRow } from "../../../core/copy.js";
import type { PrepareContext } from "./prepare.js";
import type { Access } from "./access.js";
import type { Read, open } from "./planner/reader.js";
import {
  integer,
  text,
  type Column,
  type LogicalSchema,
  type Row,
  type Value,
} from "../../../core/logical.js";

export type Point = { latitude: number; longitude: number };
/** Web Mercator tile level of the cells. 15 is about 1 km wide at 35 degrees north. */
const defaultLevel = 15;
/** Coordinates are stored as integers in units of 1e-7 degrees, about 1 cm. */
export const scale = 1e7;
const shapeKey = "sdb_shape";

export const column = (longitude: number, level: number) => ((longitude + 180) / 360) * 2 ** level;
export const row = (latitude: number, level: number) =>
  ((1 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / Math.PI) / 2) * 2 ** level;
export const cellId = (x: number, y: number, level: number) => x * 2 ** level + y;

/** Even-odd rule over every ring, so holes and separate parts need no special case. */
export function inside(shape: string, { latitude, longitude }: Point) {
  if (!shape) return true; // The area covers the whole cell.
  const px = longitude * scale;
  const py = latitude * scale;
  let found = false;
  for (const ring of JSON.parse(shape) as number[][]) {
    let x = 0;
    let y = 0;
    let firstX = 0;
    let firstY = 0;
    for (let i = 0; i <= ring.length; i += 2) {
      const last = i === ring.length;
      const nextX = last ? firstX : x + ring[i];
      const nextY = last ? firstY : y + ring[i + 1];
      if (i === 0) [firstX, firstY] = [nextX, nextY];
      else if (y > py !== nextY > py && px < ((nextX - x) * (py - y)) / (nextY - y) + x)
        found = !found;
      [x, y] = [nextX, nextY];
    }
  }
  return found;
}

/** Areas that contain a point. The geometry column holds GeoJSON Polygon or MultiPolygon text. */
export function covers<S extends LogicalSchema, C extends Column<S> & { kind: "text" }>(
  geometry: C & Column<S>,
  { level = defaultLevel }: { level?: number } = {},
) {
  if (!Number.isSafeInteger(level) || level < 1 || level > 15)
    throw Error("covers: level must be an integer from 1 to 15");
  // The level is part of the name, so opening data built with another level fails.
  const cellKey = "sdb_cell_" + level;
  const { [geometry.name]: _, ...kept } = geometry.logical;
  for (const name of [cellKey, shapeKey, "sdb_part"])
    if (Object.keys(kept).some((key) => key.toLowerCase() === name))
      throw Error(`Column "${name}" is reserved by covers()`);
  const stored: LogicalSchema = {
    ...kept,
    [cellKey]: integer(),
    [shapeKey]: text(),
  };
  type Result = Omit<Row<S>, C["name"]>;
  return {
    logical: geometry.logical as S,
    async prepare(name: string, { db, rows }: PrepareContext) {
      const { prepareAreas } = await import("#sdb-covers-build");
      return {
        [name]: await prepareAreas(db, rows, name, geometry.name, level, [cellKey, shapeKey]),
      };
    },
    tables: (name: string): Record<string, Access> => ({
      [name]: {
        by: "key",
        key: cellKey,
        order: [],
        stable: true,
        logical: stored,
      },
    }),
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream: Read = read) {
      return withoutOptions(async (point: Point): Promise<Result[]> => {
        if (typeof point?.latitude !== "number" || typeof point.longitude !== "number")
          throw invalid("covers expects { latitude, longitude } as numbers");
        const { latitude } = point;
        // 180 and -180 are the same line. Cells start at -180.
        const longitude = point.longitude === 180 ? -180 : point.longitude;
        if (!(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180))
          throw invalid("covers needs a latitude from -90 to 90 and a longitude from -180 to 180");
        const x = Math.floor(column(longitude, level));
        const y = Math.floor(row(latitude, level));
        if (y < 0 || y >= 2 ** level || x >= 2 ** level) return [];
        const id = cellId(x, y, level);
        const found = await db.get<Record<string, Value<LogicalSchema[string]>>>(
          stream,
          name,
          String(id),
        );
        return found
          .filter(
            (r) => r[cellKey] === id && inside(r[shapeKey] as string, { latitude, longitude }),
          )
          .map(({ [cellKey]: _cell, [shapeKey]: _shape, ...r }) => copyRow(r) as Result);
      });
    },
  };
}
