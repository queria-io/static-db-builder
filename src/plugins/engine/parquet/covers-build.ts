import { DuckDBScalarFunction, INTEGER, VARCHAR, type DuckDBConnection } from "@duckdb/node-api";
import { identifier } from "../../../core/names.js";
import { cellId, column, row, scale } from "./covers.js";

type Position = [number, number];
type Ring = Position[];
type Cell = { cell: number; shape: string };

/** Keep the part of a ring on one side of a line parallel to an axis. */
function cut(ring: Ring, axis: 0 | 1, at: number, above: boolean) {
  const keep = (p: Position) => (above ? p[axis] >= at : p[axis] <= at);
  const kept: Ring = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[(i || ring.length) - 1];
    const b = ring[i];
    if (keep(a) !== keep(b)) {
      const t = (at - a[axis]) / (b[axis] - a[axis]);
      const p: Position = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
      p[axis] = at;
      kept.push(p);
    }
    if (keep(b)) kept.push(b);
  }
  return kept;
}
const area = (ring: Ring) =>
  Math.abs(
    ring.reduce((sum, [x, y], i) => {
      const [nx, ny] = ring[(i + 1) % ring.length];
      return sum + (x * ny - nx * y);
    }, 0) / 2,
  );
function encode(ring: Ring) {
  let px = 0;
  let py = 0;
  return ring.flatMap(([x, y]) => {
    const delta = [x - px, y - py];
    [px, py] = [x, y];
    return delta;
  });
}
const integers = (ring: Ring): Ring =>
  ring.map(([x, y]) => [Math.round(x), Math.round(y)] as Position);

/** Cut an area into cells. Halving the range each time reads long borders few times. */
export function cells(geojson: string, level: number): Cell[] {
  const geometry = JSON.parse(geojson) as {
    type: string;
    coordinates: unknown;
  };
  const parts =
    geometry.type === "Polygon"
      ? [geometry.coordinates as Ring[]]
      : geometry.type === "MultiPolygon"
        ? (geometry.coordinates as Ring[][])
        : null;
  if (!parts) throw Error("covers needs Polygon or MultiPolygon, found " + geometry.type);
  const lon = (x: number) => ((x / 2 ** level) * 360 - 180) * scale;
  const lat = (y: number) =>
    ((Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** level))) * 180) / Math.PI) * scale;
  const shapes = new Map<number, number[][]>();
  for (const part of parts) {
    const rings = part.map((ring) => ring.map(([x, y]) => [x * scale, y * scale] as Position));
    let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of rings[0]) {
      [west, east] = [Math.min(west, x), Math.max(east, x)];
      [south, north] = [Math.min(south, y), Math.max(north, y)];
    }
    const split = (rings: Ring[], x0: number, x1: number, y0: number, y1: number) => {
      if (!rings.length) return;
      if (x1 - x0 === 1 && y1 - y0 === 1) {
        const id = cellId(x0, y0, level);
        const rounded = rings.map(integers).filter((ring) => ring.length > 2 && area(ring) > 0);
        if (!rounded.length) return;
        shapes.set(id, [...(shapes.get(id) ?? []), ...rounded.map(encode)]);
        return;
      }
      const wide = x1 - x0 >= y1 - y0;
      const middle = wide ? (x0 + x1) >> 1 : (y0 + y1) >> 1;
      const at = wide ? lon(middle) : lat(middle);
      const side = (above: boolean) =>
        rings.map((ring) => cut(ring, wide ? 0 : 1, at, above)).filter((ring) => ring.length > 2);
      if (wide) {
        split(side(false), x0, middle, y0, y1);
        split(side(true), middle, x1, y0, y1);
      } else {
        split(side(true), x0, x1, y0, middle);
        split(side(false), x0, x1, middle, y1);
      }
    };
    split(
      rings,
      Math.floor(column(west / scale, level)),
      Math.floor(column(east / scale, level)) + 1,
      Math.floor(row(north / scale, level)),
      Math.floor(row(south / scale, level)) + 1,
    );
  }
  const n = 2 ** level;
  return [...shapes].map(([cell, rings]) => {
    const x = Math.floor(cell / n);
    const y = cell % n;
    const box = encode(
      integers([
        [lon(x), lat(y + 1)],
        [lon(x + 1), lat(y + 1)],
        [lon(x + 1), lat(y)],
        [lon(x), lat(y)],
      ]),
    );
    // A cell inside the area keeps only its four corners, in either direction and from any start.
    const full = rings.length === 1 && rings[0].length === 8 && sameBox(rings[0], box);
    return { cell, shape: full ? "" : JSON.stringify(rings) };
  });
}
function sameBox(a: number[], b: number[]) {
  const bounds = (ring: number[]) => {
    let x = 0;
    let y = 0;
    const corners = new Set<string>();
    for (let i = 0; i < ring.length; i += 2) corners.add((x += ring[i]) + "," + (y += ring[i + 1]));
    return [...corners].sort().join(" ");
  };
  return bounds(a) === bounds(b);
}

const registered = new WeakSet<DuckDBConnection>();
export async function prepareAreas(
  db: DuckDBConnection,
  rows: string,
  name: string,
  geometry: string,
  level: number,
  [cell, shape]: readonly [string, string],
) {
  if (!registered.has(db)) {
    registered.add(db);
    db.registerScalarFunction(
      DuckDBScalarFunction.create({
        name: "sdb_cells",
        parameterTypes: [VARCHAR, INTEGER],
        returnType: VARCHAR,
        mainFunction(_info, input, output) {
          const shapes = input.getColumnVector(0);
          const levels = input.getColumnVector(1);
          for (let i = 0; i < input.rowCount; i++)
            output.setItem(
              i,
              JSON.stringify(cells(String(shapes.getItem(i)), Number(levels.getItem(i)))),
            );
          output.flush();
        },
      }),
    );
  }
  const quote = (value: string) => '"' + identifier(value) + '"';
  const table = "__sdb_areas_" + name;
  await db.run(`CREATE OR REPLACE TEMP TABLE ${quote(table)} AS
    SELECT * EXCLUDE (part), part.cell AS ${cell}, part.shape AS ${shape} FROM (
      SELECT * EXCLUDE (${quote(geometry)}),
        unnest(from_json(sdb_cells(${quote(geometry)}, ${level}), '[{"cell":"INTEGER","shape":"VARCHAR"}]')) AS part
      FROM "${rows}" WHERE ${quote(geometry)} IS NOT NULL)`);
  return table;
}
