import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { decompress } from "#sdb-sstable-decode";
import { decompress as portable } from "fzstd";
import { decompress as native } from "../dist/plugins/engine/sstable/native.js";

test("the native SSTable decoder requires an explicit condition", () => {
  assert.equal(decompress, process.execArgv.includes("--conditions=sdb-native-zstd") ? native : portable);
  execFileSync(process.execPath, [
    "--conditions=sdb-native-zstd", "--input-type=module", "-e",
    'import {decompress} from "#sdb-sstable-decode";' +
      'import {decompress as native} from "./dist/plugins/engine/sstable/native.js";' +
      'if (decompress !== native) process.exit(1);',
  ]);
});

test("native decoding handles subarrays and rejects truncated frames", () => {
  for (const text of ["[]", JSON.stringify(Array(50000).fill(["α", 42]))]) {
    const frame = zstdCompressSync(text);
    const view = Buffer.concat([Buffer.alloc(9), frame, Buffer.alloc(10)]).subarray(9, 9 + frame.length);
    assert.deepEqual(native(view), Buffer.from(portable(view)));
    assert.throws(() => native(view.subarray(0, -1)));
  }
});
