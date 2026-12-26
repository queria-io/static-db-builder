// Builds indexes from FDL datasets over HTTP. Run FDL=<path of the fdl v2 command> node test/fdl-source.mjs.
// DuckDB downloads its ducklake, iceberg and httpfs extensions.
import { DuckDBInstance } from "@duckdb/node-api";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { table, text } from "static-db-builder";
import { exact } from "static-db-builder/engine/parquet/client";
import { build, createTableClient as createClient } from "static-db-builder/engine/parquet/internals";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { fdl } from "static-db-builder/source/fdl";

const root = await mkdtemp(join(tmpdir(), "sdb-fdl-"));

const schemas = ["main", "sales"];

/** The Iceberg REST responses for the items table of each schema. fdl writes them only to object storage, not to a folder. */
async function rest(path) {
  const [, commit, route] = /^\/rest\/([^/]+)\/v1\/(.+)$/.exec(path) ?? [];
  if (!commit) return undefined;
  const catalog = "/namespaces/{namespace}";
  const [, schema] = /^namespaces\/([^/]+)/.exec(route) ?? [];
  if (schema && !schemas.includes(schema)) return undefined;
  const key = `catalog/${commit}/${schema}.items/metadata/v1.metadata.json`;
  const responses = {
    config: async () => ({
      defaults: {},
      overrides: {},
      endpoints: ["/namespaces", catalog, `${catalog}/tables`, `${catalog}/tables/{table}`].map(
        (endpoint) => `GET /v1/{prefix}${endpoint}`,
      ),
    }),
    namespaces: async () => ({ namespaces: schemas.map((name) => [name]) }),
    [`namespaces/${schema}`]: async () => ({ namespace: [schema], properties: {} }),
    [`namespaces/${schema}/tables`]: async () => ({
      identifiers: [{ namespace: [schema], name: "items" }],
    }),
    [`namespaces/${schema}/tables/items`]: async () => ({
      "metadata-location": url + key,
      metadata: JSON.parse(await readFile(join(root, "repo", key), "utf8")),
      config: {},
    }),
  };
  return responses[route]?.();
}

const server = createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, "http://localhost");
    const answer = await rest(pathname);
    if (answer) {
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(JSON.stringify(answer));
    }
    const path = join(root, "repo", pathname);
    const { size } = await stat(path);
    const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "") ?? [];
    const end = to ? Math.min(Number(to) + 1, size) : size;
    const part = from !== undefined;
    const body = (await readFile(path)).subarray(Number(from ?? 0), end);
    response.writeHead(part ? 206 : 200, {
      "accept-ranges": "bytes",
      "content-length": body.length,
      ...(part ? { "content-range": `bytes ${from}-${end - 1}/${size}` } : {}),
    });
    response.end(request.method === "HEAD" ? undefined : body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const url = `http://127.0.0.1:${server.address().port}/`;

const work = join(root, "work");
const command = resolve(process.env.FDL ?? "fdl");
const run = (...args) =>
  execFileSync(command, ["-C", work, ...args], {
    env: { ...process.env, FDL_AUTHOR_NAME: "test" },
    stdio: ["ignore", "ignore", "inherit"],
  });

/** Runs the statements on the dataset's DuckLake catalog and publishes the result as a new version. */
async function release(...statements) {
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    await db.run("INSTALL ducklake; LOAD ducklake");
    await db.run(
      `ATTACH 'ducklake:${work}/lake.duckdb' AS lake (DATA_PATH '${work}/tables/', DATA_INLINING_ROW_LIMIT 0)`,
    );
    for (const statement of statements) await db.run(statement);
    await db.run("DETACH lake");
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  run("commit", "-m", "test");
  run("push");
  run("publish");
}

try {
  await mkdir(work);
  run("init");
  const descriptor = join(work, "datapackage.json");
  await writeFile(
    descriptor,
    JSON.stringify({
      ...JSON.parse(await readFile(descriptor, "utf8")),
      name: "lake",
      "fdl:ducklake": { catalog: "lake.duckdb", path: "tables/" },
      "fdl:publish": { local: { url, store: "../repo" } },
    }),
  );
  await release(
    "CREATE TABLE lake.items (id VARCHAR, old_name VARCHAR)",
    "INSERT INTO lake.items VALUES ('001','removed'), ('002','kept')",
    "CREATE SCHEMA lake.sales",
    "CREATE TABLE lake.sales.items AS SELECT '004' AS id, 'sales' AS title",
  );
  await release(
    "DELETE FROM lake.items WHERE id='001'",
    "ALTER TABLE lake.items RENAME COLUMN old_name TO title",
  );

  const outDir = join(root, "out");
  const files = async (path) => Uint8Array.from(await readFile(join(outDir, path))).buffer;
  const buildFrom = async (columns, options) => {
    const items = table(columns);
    const config = {
      source: fdl(url, options),
      table: "items",
      indexes: { byId: exact(items.id) },
      outDir,
      destination: {
        host: workersAssets(),
        path: "data",
        manifest: "manifest.json",
        pin: { bundled: true },
      },
    };
    await build(config);
    return createClient(config, { files });
  };

  const latest = await buildFrom({ id: text(), title: text() });
  assert.deepEqual(await latest.byId("001"), []);
  assert.deepEqual(await latest.byId("002"), [{ id: "002", title: "kept" }]);
  const { resources } = JSON.parse(await readFile(join(root, "repo/datapackage.json"), "utf8"));
  const manifest = JSON.parse(new TextDecoder().decode(await files("data/manifest.json")));
  assert.equal(manifest.sourceVersion, resources.at(-1)["fdl:commit"]);
  assert.ok(manifest.sourceCreatedAt);

  const first = await buildFrom({ id: text(), old_name: text() }, { version: "^1" });
  assert.deepEqual(await first.byId("001"), [{ id: "001", old_name: "removed" }]);

  const sales = await buildFrom({ id: text(), title: text() }, { schema: "sales" });
  assert.deepEqual(await sales.byId("004"), [{ id: "004", title: "sales" }]);
  assert.deepEqual(await sales.byId("002"), []);
  console.log("PASS: deletes, renamed column, latest version, version range, schema");
} finally {
  server.close();
  await rm(root, { recursive: true, force: true });
}
