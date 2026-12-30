import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { decompress as portable } from "fzstd";
import { decompress } from "../dist/core/zstd.js";

test("the native decoder returns the same bytes as fzstd, and truncated data never looks complete", () => {
  for (const text of ["[]", JSON.stringify(Array(50000).fill(["α", 42]))]) {
    const frame = zstdCompressSync(text);
    const view = Buffer.concat([Buffer.alloc(9), frame, Buffer.alloc(10)]).subarray(9, 9 + frame.length);
    const data = decompress(view);
    assert.equal(data.constructor, Uint8Array);
    assert.deepEqual(data, portable(view));
    // Some versions of Node.js return the part they could read instead of an error.
    assert.throws(() => JSON.parse(new TextDecoder().decode(decompress(view.subarray(0, -1)))));
  }
});

test("a runtime without node:zlib uses fzstd", () => {
  const run = (setup) =>
    execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { zstdCompressSync } from "node:zlib";
      import { decompress } from "./dist/core/zstd.js";
      const frame = zstdCompressSync("rows");
      let calls = 0;
      const { process } = globalThis;
      const get = process.getBuiltinModule.bind(process);
      process.getBuiltinModule = (name) => (calls++, get(name));
      ${setup}
      const text = new TextDecoder().decode(decompress(frame));
      process.stdout.write(text + calls);
    `], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
  assert.equal(run(""), "rows1");
  assert.equal(run("globalThis.process = undefined;"), "rows0");
  assert.equal(run("process.getBuiltinModule = undefined;"), "rows0");
  assert.equal(run("process.getBuiltinModule = () => ({});"), "rows0");
});
