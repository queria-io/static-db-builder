const destination = {
  host: workersAssets(),
  pin: { bundled: true },
  path: "data",
  manifest: "index.json",
};
import { workersAssets } from "static-db-builder/host/workers-assets";
import { layoutIn, parquetTarget } from "./manifest.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { build } from "../dist/parquet-internals.js";
import { verifyLayout } from "../dist/parquet-internals.js";

test("check multiplicity, layout changes, failed candidates and deletion", async () => {
  const root = await mkdtemp(join(tmpdir(), "sdb-test-"));
  const tables = { names: { kind: "hash", key: "name", buckets: 4, order: ["id"] } };
  async function run(rows, version, config = tables, options) {
    const instance = await DuckDBInstance.create(":memory:", { threads: "1" });
    const db = await instance.connect();
    try {
      await db.run(
        "attach ':memory:' as c; create table c.main.names (id int,name varchar);" + rows,
      );
      return await build(db, config, "main", root, version, null, { destination, ...options });
    } finally {
      db.closeSync();
      instance.closeSync();
    }
  }
  async function files() {
    const paths = await readdir(root + "/data", { recursive: true, withFileTypes: true });
    return Promise.all(
      paths
        .filter((p) => p.isFile())
        .map(async (p) => [p.parentPath, p.name, await readFile(join(p.parentPath, p.name))]),
    );
  }
  try {
    const valid = "insert into c.main.names values (1,'a'),(1,'a'),(2,'𠮷')";
    const { checked, passes } = await run(valid, "v1");

    const ci = process.env.CI === "true" && process.env.SDB_CI_REPRODUCE === "1";
    assert.equal(passes.length, ci ? 2 : 1);
    if (ci) assert.equal(passes[1].verifySeconds, 0);
    assert.equal(passes[0].verifySeconds > 0, ci);
    assert.equal(checked.names, ci ? 3 : undefined);
    const first = await files();
    if (ci)
      await assert.rejects(
        run(
          "drop table c.main.names; create view c.main.names as select 1 id, uuid()::varchar as name",
          "v2",
        ),
        /rebuild mismatch/,
      );
    await assert.rejects(
      run(valid, "v2", tables, { columns: { names: [["id", "INVALID"]] } }),
      /incompatible columns/,
    );
    assert.deepEqual(await files(), first);
    await assert.rejects(
      run(valid, "v2", tables, {
        beforeSwitch: async () => {
          throw Error("search mismatch");
        },
      }),
      /search mismatch/,
    );
    assert.deepEqual(await files(), first);
    await run(valid, "v1");
    assert.deepEqual(await files(), first);
    await assert.rejects(run("insert into c.main.names values(3,null)", "v2"), /null hash key/);
    assert.deepEqual(await files(), first);
    assert.deepEqual(await readdir(root), ["data"]);
    const revised = { names: { ...tables.names, buckets: 2 } };
    const { checked: empty } = await run("", "v3", revised);
    assert.equal(empty.names, ci ? 0 : undefined);
    const last = await files();
    assert.equal(last.length, 1);
    const m = layoutIn(JSON.parse(last[0][2]));
    assert.equal(verifyLayout(revised, m, parquetTarget(destination)), "v3");
    assert.throws(() => verifyLayout(tables, m, parquetTarget(destination)), /incompatible index/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("audit the second build independently of COPY statistics and keep the active version", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-copy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tables = { items: { kind: "hash", key: "label", buckets: 4, order: ["id"] } };
  async function generate(version, corrupt, pass = "second") {
    const instance = await DuckDBInstance.create(":memory:", { threads: "1" });
    const db = await instance.connect();
    try {
      await db.run("attach ':memory:' as c;create table c.main.items as select 1 id,'a' label");
      const run = db.runAndReadAll.bind(db);
      db.runAndReadAll = async (sql, ...args) => {
        const result = await run(sql, ...args);
        if (sql.startsWith("copy ") && sql.includes(`/${pass}/`)) {
          await corrupt(result.value(result.columnNames().indexOf("filename"), 0), db);
        }
        return result;
      };
      return await build(db, tables, "main", root, version, null, { destination });
    } finally {
      db.closeSync();
      instance.closeSync();
    }
  }
  await generate("old", async () => {});
  const substitute = async (file, db) => {
    await db.run(
      `copy (select 2 id,'a' label) to '${file.replaceAll("'", "''")}' (format parquet)`,
    );
  };
  if (process.env.CI === "true" && process.env.SDB_CI_REPRODUCE === "1")
    await assert.rejects(generate("changed", substitute, "first"), /row or path mismatch/);
  if (process.env.CI === "true" && process.env.SDB_CI_REPRODUCE === "1")
    await assert.rejects(generate("changed", substitute), /rebuild mismatch/);
  await assert.rejects(
    generate("missing", (file) => rm(file), "first"),
    /ENOENT/,
  );
  const active = JSON.parse(await readFile(join(root, "data/index.json")));
  assert.equal(active.sourceVersion, "old");
  assert.deepEqual(await readdir(root), ["data"]);
});
