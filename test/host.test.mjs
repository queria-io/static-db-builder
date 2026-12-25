import { layoutIn } from "./manifest.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { exact } from "static-db-builder/engine/parquet/client";
import { objectStorage } from "static-db-builder/host/object-storage";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { build, defaultPlanner } from "static-db-builder/engine/parquet/internals";
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals";
import { limitsOf } from "../dist/core/limits.js";
import { lookupPlan } from "../dist/plugins/engine/parquet/planner/optimizer.js";

test("built-in destinations and custom profiles bound the planner", () => {
  // Earlier releases took these names. Say what to write instead.
  for (const host of ["r2", undefined, objectStorage])
    assert.throws(() => limitsOf({ host }), /Invalid host\. Use a host plugin, such as objectStorage\(\)/);
  assert.deepEqual(
    limitsOf({ host: workersAssets(), limits: { maxFiles: 100001, maxFile: 2 ** 30 } }),
    {
      maxFiles: 95000,
      maxFile: 25 * 2 ** 20,
      range: false,
      maxReadBytes: 65536,
    },
  );
  assert.equal(limitsOf({ host: objectStorage() }).maxFile, 5 * 2 ** 40 - 5 * 2 ** 30);
  for (const props of [
    { range: 0 },
    { maxFiles: 0 },
    { maxFile: Infinity },
    { reserveFiles: 100000 },
    { delivery: "other" },
  ])
    assert.throws(() => limitsOf({ host: { ...workersAssets(), ...props } }), /Invalid host/);
  for (const range of [true, false]) {
    assert.equal(lookupPlan(65536, 4, 2 ** 20, 65536, range).partial, false);
    assert.equal(lookupPlan(65536, 3, 2 ** 20, 65536, range).partial, range);
  }
});

test("same input and limits use whole files without Range and groups with Range", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sdb-host-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "keys.parquet");
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    await db.run(
      `copy (select lpad(i::varchar,6,'0') as label, i::int as id from range(5000) t(i)) to '${file}' (format parquet)`,
    );
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  for (const range of [false, true]) {
    const host = { ...objectStorage(), maxFiles: 2, maxFile: 2 ** 20, range };
    let passed;
    const config = {
      indexes: { byLabel: exact("label", { key: (q) => q, accept: () => true }) },
      destination: { host, path: "data", manifest: "v.json", pin: { version: "v1" } },
      source: { files: [file], version: "v1" },
      outDir: dir,
      planner: {
        write(ctx) {
          passed = ctx.limits;
          return defaultPlanner.write(ctx);
        },
      },
    };
    const result = await build(config);
    assert.deepEqual(passed, {
      maxFiles: 2,
      maxFile: 2 ** 20,
      range,
      maxReadBytes: 65536,
    });
    assert.deepEqual(result.limits, passed);
    const manifest = JSON.parse(await readFile(join(dir, "data/v.json")));
    assert.equal(!!layoutIn(manifest).ranges, range);
    const objects = new Map();
    await result.publish(async (path, bytes) => objects.set(path, Uint8Array.from(bytes).buffer));
    assert.equal([...objects.keys()].at(-1), "current.json");
    const client = await createClient(
      { ...config, destination: { ...config.destination, pin: { current: true } } },
      {
        files: async (path) => objects.get(path),
        range: async (path, start, len) => {
          assert.ok(range);
          return objects.get(path).slice(start, start + len);
        },
      },
    );
    assert.deepEqual(await client.byLabel("003200"), [{ label: "003200", id: 3200 }]);
  }
});
