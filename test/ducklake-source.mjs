// Reads FDL datasets over HTTP. DuckDB downloads its ducklake and httpfs extensions.
import { workersAssets } from "static-db-builder/host/workers-assets";
import { DuckDBInstance } from "@duckdb/node-api";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { build } from "static-db-builder/engine/parquet/internals";
import { fdl } from "static-db-builder/source/fdl";
import { table, text } from "static-db-builder";
import { exact } from "static-db-builder/engine/parquet/client";
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals";

const root = await mkdtemp(join(tmpdir(), "sdb-lake-"));
const id = "019a2f10-0c4d-7e88-a1b2-000000000001";
const server = createServer(async (request, response) => {
  try {
    const path = join(root, new URL(request.url, "http://localhost").pathname);
    const { size } = await stat(path);
    const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "") ?? [];
    const end = to ? Math.min(Number(to) + 1, size) : size;
    const part = from !== undefined;
    response.writeHead(part ? 206 : 200, {
      "accept-ranges": "bytes",
      "content-length": end - Number(from ?? 0),
      ...(part ? { "content-range": `bytes ${from}-${end - 1}/${size}` } : {}),
    });
    response.end(
      request.method === "HEAD" ? undefined : (await readFile(path)).subarray(Number(from ?? 0), end),
    );
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const url = (name) => `http://127.0.0.1:${server.address().port}/${name}/`;

/** Writes one version of a dataset. DuckLake keeps the data path it was made with. */
async function dataset(db, name, dependencies, statements) {
  const base = join(root, name, "versions", id);
  await mkdir(base, { recursive: true });
  await mkdir(join(root, name, "refs/heads"), { recursive: true });
  await db.run(
    `ATTACH 'ducklake:${base}/metadata.db' AS ${name} (DATA_PATH '${root}/${name}/tables/', DATA_INLINING_ROW_LIMIT 0)`,
  );
  for (const statement of statements) await db.run(statement);
  const write = (path, value) =>
    writeFile(
      join(root, name, path),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  await write("fdl.json", { fdl: "0.1" });
  await write("HEAD", "ref: refs/heads/main");
  await write("refs/heads/main", id);
  await write(`versions/${id}/version.json`, {
    fdl: "0.1",
    id,
    parents: [],
    created_at: "2026-12-21",
  });
  await write(`versions/${id}/tables.json`, { tables: {}, dependencies });
}

try {
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    await db.run("INSTALL ducklake; LOAD ducklake");
    await dataset(db, "lake", {}, [
      "CREATE TABLE lake.items (id VARCHAR, old_name VARCHAR)",
      "INSERT INTO lake.items VALUES ('001','removed'), ('002','kept')",
      "DELETE FROM lake.items WHERE id='001'",
      "ALTER TABLE lake.items RENAME COLUMN old_name TO title",
    ]);
    // The rows of this dataset come from the other one.
    // One more dataset reads both, and names a version of the first that does not exist.
    const other = "00000000-0000-7000-8000-000000000009";
    await dataset(db, "mixed", { lake: { url: url("lake"), version: other } }, [
      "CREATE TABLE mixed.items AS SELECT '003' AS id, 'stored' AS title",
      "CREATE VIEW mixed.other AS SELECT * FROM lake.items",
    ]);
    await dataset(db, "views", { lake: { url: url("lake"), version: id } }, [
      "CREATE VIEW views.items AS SELECT id, upper(title) AS title FROM lake.items",
      "CREATE SCHEMA views.sales",
      "CREATE TABLE views.sales.items AS SELECT '004' AS id, 'sales' AS title",
    ]);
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
  const items = table({ id: text(), title: text() });
  const config = {
    source: fdl(url("lake"), { version: id }),
    table: "items",
    indexes: { byId: exact(items.id) },
    outDir: join(root, "out"),
    destination: {
      host: workersAssets(),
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
  const manifest = JSON.parse(new TextDecoder().decode(before));
  assert.equal(manifest.sourceVersion, id);
  assert.equal(manifest.sourceCreatedAt, "2026-12-21");
  await writeFile(join(root, "lake/versions", id, "expired.json"), "{}");
  await assert.rejects(build(config), /past retention or withdrawn/);
  await assert.rejects(build({ ...config, source: fdl(url("lake")) }), /past retention/);
  assert.deepEqual(await files("data/manifest.json"), before);
  await rm(join(root, "lake/versions", id, "expired.json"));
  await build({ ...config, source: fdl(url("views")) });
  const viewed = await createClient(config, { files });
  assert.deepEqual(await viewed.byId("002"), [{ id: "002", title: "KEPT" }]);
  await build({ ...config, source: fdl(url("views"), { schema: "sales" }) });
  const sales = await createClient(config, { files });
  assert.deepEqual(await sales.byId("004"), [{ id: "004", title: "sales" }]);
  assert.deepEqual(await sales.byId("002"), []);
  await build({ ...config, source: fdl(url("mixed")) });
  const stored = await createClient(config, { files });
  assert.deepEqual(await stored.byId("003"), [{ id: "003", title: "stored" }]);
  console.log("PASS: deletes, renamed column, expired version, view over another dataset, stored table next to a view");
} finally {
  server.close();
  await rm(root, { recursive: true, force: true });
}
