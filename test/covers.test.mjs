import { test } from "node:test";
import assert from "node:assert/strict";
import { cells } from "../dist/plugins/engine/parquet/covers-build.js";
import { cellId, column, inside, row } from "../dist/plugins/engine/parquet/covers.js";

const level = 15;
const box = (w, s, e, n) => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s],
];
const search = (geometry) => {
  const found = new Map(cells(JSON.stringify(geometry), level).map((c) => [c.cell, c.shape]));
  return (longitude, latitude) => {
    const id = cellId(
      Math.floor(column(longitude, level)),
      Math.floor(row(latitude, level)),
      level,
    );
    return found.has(id) && inside(found.get(id), { latitude, longitude });
  };
};

test("covers() keeps holes, separate parts and cells that lie wholly inside", () => {
  const at = search({
    type: "MultiPolygon",
    coordinates: [
      [box(139, 35, 139.1, 35.1), box(139.04, 35.04, 139.06, 35.06)],
      [box(139.2, 35, 139.201, 35.001)],
    ],
  });
  assert.equal(at(139.02, 35.02), true);
  assert.equal(at(139.05, 35.05), false, "hole");
  assert.equal(at(139.2005, 35.0005), true, "second part");
  assert.equal(at(139.15, 35.05), false, "between the parts");
  assert.equal(at(139.0999999, 35.05), true);
  assert.equal(at(139.1000001, 35.05), false);
});

test("covers() assigns every point of adjoining areas to exactly one of them", () => {
  const west = search({
    type: "Polygon",
    coordinates: [box(139, 35, 139.05, 35.1)],
  });
  const east = search({
    type: "Polygon",
    coordinates: [box(139.05, 35, 139.1, 35.1)],
  });
  for (let i = 1; i < 2000; i++) {
    const [x, y] = [139 + i * 0.00005, 35 + ((i * 37) % 1999) * 0.00005];
    assert.equal(Number(west(x, y)) + Number(east(x, y)), 1, `${x},${y}`);
  }
});

test("covers() stores a cell wholly inside the area without coordinates", () => {
  const parts = cells(
    JSON.stringify({
      type: "Polygon",
      coordinates: [box(139, 35, 139.1, 35.1)],
    }),
    level,
  );
  assert.ok(parts.some((p) => p.shape === ""));
  assert.ok(parts.some((p) => p.shape !== ""));
});

test("covers() rejects geometry that is not an area", () => {
  assert.throws(() => cells('{"type":"Point","coordinates":[139,35]}', level), /found Point/);
});

test("covers() finds points next to a cell line that rounding moved", () => {
  // The hole keeps coordinates in this cell. Its right line is 139.031982421875.
  const at = search({
    type: "Polygon",
    coordinates: [box(139, 35, 139.1, 35.1), box(139.025, 35.041, 139.026, 35.042)],
  });
  for (const x of [139.0319823, 139.0319824, 139.03198242, 139.0319825])
    assert.equal(at(x, 35.0415), true, String(x));

  const triangle = search({
    type: "Polygon",
    coordinates: [
      [
        [139, 35],
        [140, 35],
        [139.5, 36],
      ],
    ],
  });
  const n = 2 ** level;
  const first = Math.ceil(column(139.3, level));
  for (let x = first; (x / n) * 360 - 180 < 139.7; x++)
    for (const step of [-1e-7, -5e-8, -1e-9, 0, 1e-9, 5e-8, 1e-7])
      assert.equal(triangle((x / n) * 360 - 180 + step, 35.2), true, `${x} ${step}`);
  const lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  for (let y = Math.ceil(row(35.5, level)); lat(y) > 35.1; y++)
    for (const step of [-1e-7, -5e-8, -1e-9, 0, 1e-9, 5e-8, 1e-7])
      assert.equal(triangle(139.5, lat(y) + step), true, `${y} ${step}`);
});

test("covers() skips empty shapes and stays within the grid", () => {
  for (const geometry of [
    { type: "Polygon", coordinates: [] },
    { type: "Polygon", coordinates: [[]] },
    { type: "MultiPolygon", coordinates: [] },
  ])
    assert.deepEqual(cells(JSON.stringify(geometry), level), []);
  const world = cells(
    JSON.stringify({ type: "Polygon", coordinates: [box(-180, -90, 180, 90)] }),
    5,
  );
  assert.equal(world.length, 4 ** 5);
  assert.ok(world.every((c) => c.shape === ""));
});
