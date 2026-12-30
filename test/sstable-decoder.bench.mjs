// Run after npm run build. This isolates decoding from host I/O.
import assert from "node:assert/strict";
import { zstdCompressSync } from "node:zlib";
import { decompress as portable } from "fzstd";
import { decompress as native } from "../dist/plugins/engine/sstable/native.js";

const start = performance.now();
const frames = Array.from({ length: 100 }, (_, b) => zstdCompressSync(JSON.stringify(
  Array.from({ length: 1000 }, (_, i) => [
    1000 * b + i, "category-" + (i % 17), "sample".repeat(16), (b + 1) * (i + 1),
  ]),
)));
console.log({ bytes: frames.reduce((n, x) => n + x.length, 0), encodeMs: performance.now() - start });
for (const frame of frames) assert.deepEqual(native(frame), Buffer.from(portable(frame)));
for (let trial = 0; trial < 6; trial++) {
  const order = Object.entries({ portable, native });
  for (const [name, decode] of trial % 2 ? order.reverse() : order) {
    const begin = process.cpuUsage();
    let size = 0;
    for (const frame of frames) size += decode(frame).length;
    const { user, system } = process.cpuUsage(begin);
    console.log(trial, name, size, (user + system) / 1000);
  }
}
