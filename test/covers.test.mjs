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
