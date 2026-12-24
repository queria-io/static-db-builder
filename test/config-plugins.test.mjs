import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import { createClient } from "static-db-builder/client";
import { exact, query } from "static-db-builder/engine/parquet";
import { aws } from "static-db-builder/preset/aws";
import { azure } from "static-db-builder/preset/azure";
import { cloudflare } from "static-db-builder/preset/cloudflare";
import { googleCloud } from "static-db-builder/preset/google-cloud";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { csv } from "static-db-builder/source/csv";
import { applyPlugins } from "../dist/core/config-plugin.js";
import { s3Server } from "./s3-server.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const credentials = { AWS_ACCESS_KEY_ID: "sdbtest", AWS_SECRET_ACCESS_KEY: "sdbtest-secret" };
const bucket = { accountId: "0".repeat(32), bucket: "my-data" };

async function project(t, files = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "sdb plugins-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "node_modules"));
  await symlink(root, join(cwd, "node_modules/static-db-builder"));
  const write = async (name, body) => {
    await mkdir(dirname(join(cwd, name)), { recursive: true });
    await writeFile(join(cwd, name), body);
  };
  await write("package.json", '{"type":"module"}');
  for (const [name, body] of Object.entries(files)) await write(name, body);
  const run = (...args) => {
    const env = { ...process.env, ...credentials, NO_COLOR: "1" };
    delete env.FORCE_COLOR;
    const cli = join(root, "dist/cli/main.js");
    return new Promise((resolve) =>
      execFile(process.execPath, [cli, ...args], { cwd, env }, (error, out, err) =>
        resolve({ ok: !error, out, err }),
      ),
    );
  };
  return { cwd, write, run, build: () => run("build") };
}

const settings = (rest = "", options = "") => `
import { defineConfig } from "static-db-builder/config";
import { exact } from "static-db-builder/engine/parquet";
import { cloudflare } from "static-db-builder/preset/cloudflare";
export default defineConfig({
  plugins: [cloudflare({ accountId: "${bucket.accountId}", bucket: "my-data" ${options} })],
  ${rest}
});`;
const items = "id,title\n1,Apple\n2,Banana\n";

test("one plugin builds every file in the data folder for R2", async (t) => {
  const p = await project(t, {
    "sdb.config.ts": settings(),
    "data/items.csv": items,
    "data/notes.txt": "not a table",
    "data/.items.csv": "hidden",
  });
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  await db.run(`copy (select 7 as code, 'East' as name) to '${join(p.cwd, "data/shops.parquet")}' (format parquet)`);
  db.closeSync();
  instance.closeSync();
  const { ok, err } = await p.build();
  assert.ok(ok, err);
  const generated = join(p.cwd, "src/sdb.generated.ts");
  assert.doesNotMatch(await readFile(generated, "utf8"), /my-data|preset|0{32}/);
  const { search } = await import(pathToFileURL(generated).href);
  // sdb deploy writes the pointer. Open the built files directly.
  const read = async (path) => {
    const body = await readFile(join(p.cwd, ".sdb/build", path)).catch(() => null);
    return body && new Uint8Array(body).buffer;
  };
  const client = await createClient(
    { ...search, destination: { ...search.destination, pin: { bundled: true }, host: workersAssets() } },
    { files: read, range: async (path, at, length) => (await read(path)).slice(at, at + length) },
  );
  assert.deepEqual(await client.items.query({ where: { id: 2 } }), [{ id: 2, title: "Banana" }]);
  assert.deepEqual(await client.shops.query({}), [{ code: 7, name: "East" }]);
});

test("each cloud has a plugin that differs only in the host", async (t) => {
  const p = await project(t, { "d/items.csv": items });
  const data = join(p.cwd, "d");
  for (const [name, plugin] of Object.entries({
    "aws()": aws({ region: "us-east-1", bucket: "b", data }),
    "cloudflare()": cloudflare({ ...bucket, data }),
    "googleCloud()": googleCloud({ bucket: "b", data }),
    "azure()": azure({ account: "abc", container: "b", data }),
  })) {
    assert.equal(plugin.name, name);
    const { source, indexes, host } = await applyPlugins({ plugins: [plugin] });
    assert.equal(typeof source.snapshot, "function");
    assert.deepEqual(Object.keys(indexes), ["items"]);
    assert.equal(host.delivery, "versioned");
  }
});

test("written settings win over the plugin, one table at a time", async (t) => {
  const p = await project(t, { "d/items.csv": items, "d/shops.csv": items });
  const plugins = [cloudflare({ ...bucket, data: join(p.cwd, "d") })];
  const byId = { byId: exact("id") };
  const some = await applyPlugins({ plugins, indexes: { items: byId }, path: "search" });
  assert.equal(some.indexes.items, byId);
  assert.equal(some.indexes.shops.query.type, "query");
  assert.equal(some.path, "search");
  assert.equal(typeof some.host.storage, "function");
  assert.ok(!("plugins" in some));

  const source = csv("./elsewhere.csv");
  const own = await applyPlugins({ plugins, source });
  assert.equal(own.source, source);
  assert.equal(own.indexes, undefined);
  const host = { mine: true };
  assert.equal((await applyPlugins({ plugins, host })).host, host);
});

test("two plugins cannot give the same setting unless it is written", async () => {
  const plugin = (name, config) => ({ name, config: () => config });
  const first = { items: { query: query() } };
  const a = plugin("a", { path: "x", indexes: first });
  const b = plugin("b", { path: "y", indexes: { shops: { query: query() } } });
  await assert.rejects(applyPlugins({ plugins: [a, b] }), /Both a and b set path/);
  const { indexes, path } = await applyPlugins({ plugins: [a, b], path: "z" });
  assert.equal(path, "z");
  assert.deepEqual(Object.keys(indexes), ["items", "shops"]);
  assert.deepEqual(Object.keys(first), ["items"]);
  const c = plugin("c", { indexes: first });
  await assert.rejects(applyPlugins({ plugins: [a, c] }), /Both a and c set indexes.items/);
  await applyPlugins({ plugins: [a, c], indexes: { items: {} } });
  await assert.rejects(applyPlugins({ plugins: [cloudflare] }), /plugins\[0\] is not a plugin/);
  await assert.rejects(applyPlugins({ plugins: a }), /Set plugins to a list/);
  await assert.rejects(applyPlugins({ plugins: [plugin("d")] }), /d must return settings/);
  await assert.rejects(applyPlugins({ plugins: [plugin("d", { plugins: [] })] }), /cannot add plugins/);
});

test("a data folder that cannot be used says what to change", async (t) => {
  const p = await project(t, { "sdb.config.ts": settings() });
  const fails = async (message) => {
    const { ok, err } = await p.build();
    assert.ok(!ok);
    assert.match(err, message);
  };
  await fails(/No folder data/);
  await p.write("data/notes.txt", "a");
  await fails(/No CSV or Parquet files in data/);
  await p.write("data/my-items.csv", items);
  await fails(/Rename data\/my-items\.csv/);
  await rm(join(p.cwd, "data/my-items.csv"));
  await p.write("data/items.csv", items);
  await p.write("data/items.parquet", "");
  await fails(/Both data\/items\.csv and data\/items\.parquet are the table items/);
  await rm(join(p.cwd, "data/items.parquet"));
  await p.write("data/items.csv", items + "3,Cherry\n".repeat(1_200_000));
  await fails(/items: \{ byId: exact\("id"\) \}/);
  // Declaring the table accepts its size.
  await p.write("sdb.config.ts", settings(`indexes: { items: { byId: exact("id") } },`));
  const { ok, err } = await p.build();
  assert.ok(ok, err);
  await p.write("sdb.config.ts", settings(`source: { snapshot() {} },`));
  await fails(/needs indexes with at least one table/);
});

test("a deployed version can be selected again after the data folder is gone", async (t) => {
  const server = await s3Server("sdb-test");
  t.after(server.close);
  const host = `host: s3({ endpoint: "${server.endpoint}", region: "us-east-1", bucket: "sdb-test" }),`;
  const p = await project(t, {
    ".shared/items.csv": items,
    "sdb.config.ts":
      'import { s3 } from "static-db-builder/host/s3";' + settings(host, ', data: ".shared"'),
  });
  const run = async (...args) => {
    const { ok, out, err } = await p.run(...args);
    assert.ok(ok, err);
    return out;
  };
  const deployed = /switched to (\S+)/.exec(await run("deploy"))[1];
  await rm(join(p.cwd, ".shared"), { recursive: true });
  assert.match(await run("versions", "list"), new RegExp(deployed + ".*in use"));
  assert.match(await run("versions", "deploy", deployed), /switched to/);
  assert.match((await p.run("deploy")).err, /No folder/);
});
