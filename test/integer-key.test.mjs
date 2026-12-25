import { objectStorage } from "static-db-builder/host/object-storage";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { table, integer, bigint } from "static-db-builder";
import { exact } from "static-db-builder/engine/parquet/client";
import { build } from "static-db-builder/engine/parquet/internals";
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals";
import { hash } from "../dist/plugins/engine/parquet/planner/layout.js";
import { layoutIn } from "./manifest.mjs";

test("Iceberg promotes int to long, distinct from UTF-8 text", () => {
  // https://iceberg.apache.org/spec/#appendix-b-32-bit-hash-requirements
  assert.equal(hash(34n, 2 ** 31), 2017239379);
  assert.equal(hash("34", 2 ** 31), -427558391 & 0x7fffffff);
  assert.throws(() => hash(2n ** 63n, 7), /signed 64-bit/);
});

test("exact handles negative integers and 64-bit keys in buckets and range reads", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sdb-numeric-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "items.parquet");
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    await db.run(`copy (select i::int as id, i * 1000000000000000::bigint as n
      from range(-7000,7000) r(i)) to '${file}' (format parquet)`);
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  const items = table({ id: integer(), n: bigint() });
  for (const partial of [false, true]) {
    const config = {
      indexes: { byId: exact(items.id), byN: exact(items.n) },
      source: { version: "one", files: [file] },
      destination: {
        host: partial ? objectStorage() : workersAssets(),
        path: "data",
        manifest: "manifest.json",
        pin: partial ? { version: "one" } : { bundled: true },
        limits: partial ? { maxFiles: 3 } : {},
      },
      outDir: join(dir, partial ? "ranges" : "whole"),
    };
    await build(config);
    const get = (p) => readFile(join(config.outDir, p));
    const manifest = JSON.parse(await get("data/manifest.json"));
    const layout = layoutIn(manifest);
    assert.equal(!!layout.ranges?.byId, partial);
    assert.equal(!!layout.ranges?.byN, partial);
    if (!partial) assert.ok(layout.tables.byId.buckets > 1);
    const client = await createClient(config, {
      manifest,
      files: async (p) => {
        assert.ok(!partial);
        return new Uint8Array(await get(p)).buffer;
      },
      range: async (p, start, length) => {
        assert.ok(partial);
        return new Uint8Array((await get(p)).subarray(start, start + length)).buffer;
      },
    });
    for (const id of [-7000, -10, -1, 0, 1, 34, 6999]) {
      const n = BigInt(id) * 1000000000000000n;
      assert.deepEqual(await client.byId(id), [{ id, n }]);
      assert.deepEqual(await client.byN(n), [{ id, n }]);
    }
    assert.deepEqual(await client.byN(1000000000000001n), []);
  }
});
