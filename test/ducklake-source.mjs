// Run separately with the DuckLake extension installed for this DuckDB version.
import { DuckDBInstance } from "@duckdb/node-api";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { fdl, build } from "static-db-builder/build";
import { exact, table, text } from "static-db-builder";
import { createTableClient as createClient } from "static-db-builder/client";

const root = await mkdtemp(join(tmpdir(), "sdb-lake-"));
try {
  const base = join(root, "versions/v1");
  await mkdir(base, { recursive: true });
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    await db.run("LOAD ducklake");
    await db.run(
      `ATTACH 'ducklake:${base.replaceAll("'", "''")}/metadata.db' AS lake (DATA_INLINING_ROW_LIMIT 0)`,
    );
    await db.run("CREATE TABLE lake.items (id VARCHAR, old_name VARCHAR)");
    await db.run("INSERT INTO lake.items VALUES ('001','removed'), ('002','kept')");
    await db.run("DELETE FROM lake.items WHERE id='001'");
    await db.run("ALTER TABLE lake.items RENAME COLUMN old_name TO title");
    const paths = (
      await db.runAndReadAll(
        "select data_file, delete_file from ducklake_list_files('lake', 'items')",
      )
    ).getRows();
    assert.equal(paths.length, 1);
    assert.ok(paths[0][1]);
    const raw = await db.runAndReadAll(
      `select id,old_name from read_parquet('${paths[0][0].replaceAll("'", "''")}') order by id`,
    );
    assert.deepEqual(raw.getRows(), [
      ["001", "removed"],
      ["002", "kept"],
    ]);
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  let expired = false;
  const resolver = {
    httpStore: () => ({ text: async () => null }),
    resolve: async () => "v1",
    readVersion: async (_, id) => {
      if (expired) throw Error("version expired");
      return { record: { id, created_at: "2026-12-21" } };
    },
  };
  const source = fdl(
    root,
    { ...resolver, resolve: async () => assert.fail("unexpected main lookup") },
    { version: "v1" },
  );
  const items = table({ id: text(), title: text() });
  const config = {
    source,
    table: "items",
    schema: "main",
    indexes: { byId: exact(items.id) },
    outDir: join(root, "out"),
    destination: {
      host: "workers-assets",
      path: "data",
      manifest: "manifest.json",
      pin: { bundled: true },
    },
  };
  await build(config);
  const files = async (p) => Uint8Array.from(await readFile(join(config.outDir, p))).buffer;
  const client = await createClient(config, { files });
  assert.deepEqual(await client.byId("001"), []);
  assert.deepEqual(await client.byId("002"), [{ id: "002", title: "kept" }]);
  const before = await files("data/manifest.json");
  expired = true;
  await assert.rejects(build(config), /version expired/);
  await assert.rejects(build({ ...config, source: fdl(root, resolver) }), /version expired/);
  assert.deepEqual(await files("data/manifest.json"), before);
  console.log("PASS: raw 2, indexed 1, renamed title, expired update rejected");
} finally {
  await rm(root, { recursive: true, force: true });
}
