import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePointer, encodePointer } from "../dist/core/transport.js";

const selected = { sourceVersion: "v1", revision: "a".repeat(64), preload: { parquet: ["items"] } };
const changed = (change) => {
  const pointer = JSON.parse(new TextDecoder().decode(encodePointer(selected)));
  change(pointer);
  return () => decodePointer(new TextEncoder().encode(JSON.stringify(pointer)));
};

test("a client reads a pointer only when it understands all of it", () => {
  assert.deepEqual(changed(() => {})(), selected);
  // Later releases can add fields.
  assert.deepEqual(changed((p) => Object.assign(p, { more: 1 }))(), selected);
  assert.throws(changed((p) => (p.format = 2)), /has format 2, but this client reads format 1/);
  assert.throws(changed((p) => delete p.format), /has format undefined/);
  assert.throws(
    changed((p) => {
      p.versions[0].percent = 50;
      p.versions.push({ ...p.versions[0], revision: "b".repeat(64) });
    }),
    /cannot divide users/,
  );
  assert.throws(changed((p) => (p.versions[0].percent = 0)), /cannot divide users/);
});
