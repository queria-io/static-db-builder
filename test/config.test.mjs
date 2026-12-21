import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { build, fdl, httpPublished } from "static-db-builder/build";
import { exact } from "static-db-builder";

test("FDL resolves main once and checks the version record", async () => {
  const client = {
    httpStore: (root) => ({
      text: async (key) => {
        assert.equal(root + key, "https://example.com/x/versions/v1/version.json");
        return JSON.stringify({ id: "v1", created_at: "2026-12-01" });
      },
    }),
    resolve: async (_, ref) => {
      assert.equal(ref, "refs/heads/main");
      return "v1";
    },
  };
  assert.deepEqual(await fdl("https://example.com/x", client)(), {
    catalog: "ducklake:https://example.com/x/versions/v1/metadata.db",
    version: "v1",
    createdAt: "2026-12-01",
  });
  await assert.rejects(
    fdl("https://example.com/x", {
      ...client,
      httpStore: () => ({ text: async () => '{"id":"v2"}' }),
    }),
    /version mismatch/,
  );
});

test("config pins the source once and rejects changed answers before replacing the previous version", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sdb-config-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const catalog = join(dir, "items.db");
  const instance = await DuckDBInstance.create(catalog);
  const db = await instance.connect();
  await db.run("create table items as select 'A' as label");
  db.closeSync();
  instance.closeSync();
  const config = {
    source: { catalog, version: "local" },
    schema: "main",
    table: "items",
    indexes: { labels: exact("label", { order: [], key: (q) => q, accept: () => true }) },
    destination: {
      host: "workers-assets",
      pin: { bundled: true },
      path: "data",
      manifest: "index.json",
    },
    columns: { labels: [["label", "BYTE_ARRAY", "UTF8", "OPTIONAL"]] },
    outDir: dir,
  };
  await build(config);
  const reference = join(dir, "data");
  const previous = await readFile(join(reference, "index.json"));
  const workload = join(dir, "input.jsonl");
  await writeFile(workload, '"A"');
  let calls = 0;
  const source = async () => {
    calls++;
    return config.source;
  };
  await build({ ...config, source });
  assert.equal(calls, 1);
  // prepare runs once per version, reference first: answer by version to force a mismatch.
  let opened = 0;
  const check = {
    reference,
    inputs: [workload],
    prepare: async () => (++opened % 2 === 1 ? "reference" : "candidate"),
    answer: async (_db, _q, side) => side,
  };
  await assert.rejects(build({ ...config, source, check }), /answer/);
  assert.equal(calls, 2);
  const m = JSON.parse(previous);
  assert.equal(m.files, 2);
  assert.match(m.revision, /^[a-f0-9]{64}$/);
  // Storage growth must not reject a compatible release.
  await build({
    ...config,
    check: {
      ...check,
      reference: async () => ({
        manifest: { ...m, version: "older", bytes: 1, files: 1 },
        read: async () => null,
      }),
      prepare: undefined,
      answer: async () => true,
    },
  });
  await build({ ...config, check: { ...check, reference: null } });
  assert.deepEqual(await readFile(join(reference, "index.json")), previous);
});

test("publication reads are pinned and a failed lookup never means initial build", async () => {
  const base = new URL("https://example.com/_sdb/");
  const dest = { path: "data", manifest: "version.json" };
  const headers = { ETag: '"rev"' };
  let i = 0;
  const load = httpPublished(base, "token", dest, async (url, req) => {
    assert.equal(req.headers.Authorization, "Bearer token");
    assert.equal(req.redirect, "error");
    if (!i++) {
      assert.equal(url.pathname, "/_sdb/data/version.json");
      return Response.json({ files: 4, bytes: 100 }, { headers });
    }
    assert.equal(req.headers["If-Match"], headers.ETag);
    return new Response(null, { status: i === 2 ? 204 : 412, headers });
  });
  const prior = await load();
  assert.equal(await prior.read("data/a.parquet"), null);
  await assert.rejects(prior.read("data/b.parquet"), /changed/);
  await assert.rejects(
    httpPublished(base, "token", dest, async () => new Response(null, { status: 404 }))(),
    /unavailable/,
  );
});

test("published ranges must match the pinned entity and requested interval", async () => {
  const destination = { path: "data", manifest: "version.json" };
  let mode = "ok";
  const get = async (url, { headers }) => {
    if (url.pathname.endsWith(".json")) return Response.json({}, { headers: { etag: '"v1"' } });
    assert.equal(headers.Range, "bytes=10-12");
    assert.equal(headers["If-Match"], '"v1"');
    return new Response(new Uint8Array(mode === "short" ? 2 : 3), {
      status: mode === "full" ? 200 : 206,
      headers: {
        etag: mode === "version" ? '"v2"' : '"v1"',
        "content-range": mode === "offset" ? "bytes 0-2/50" : "bytes 10-12/50",
      },
    });
  };
  const { read } = await httpPublished(new URL("https://example.org/"), "x", destination, get)();
  assert.equal((await read.range("data/a.parquet", 10, 3)).byteLength, 3);
  for (mode of ["version", "offset", "short", "full"])
    await assert.rejects(read.range("data/a.parquet", 10, 3), /published range/);
});
