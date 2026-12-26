import { objectStorage } from "static-db-builder/host/object-storage";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { engineIn, layoutIn, manifestOf } from "./manifest.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DuckDBInstance } from "@duckdb/node-api";
import { prefix } from "static-db-builder/engine/parquet/client";
import { all, lookup } from "static-db-builder/engine/parquet/internals";
import { build } from "static-db-builder/engine/parquet/internals";
import { loadManifest } from "static-db-builder/client";
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals";

test("one sorted table, inclusive file bounds, ties, non-BMP characters and table overrides", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "prefix-"));
  const catalog = join(outDir, "source.db");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const instance = await DuckDBInstance.create(catalog);
  const db = await instance.connect();
  try {
    await db.run(`create table labels as select * from (values ('𠮷田',5),('𠮷田',1),('𠮷田',2),('𠮷野',7),('東',4),('東京',8),('﨑',6),(repeat('a',633),3)) t(label,id);
      create table tags as select 'tag' as code;
      create table synonyms as select 'id' as code;
      copy labels to '${outDir}/src.parquet' (format parquet)`);
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  const destination = {
    host: workersAssets(),
    path: "data",
    manifest: "v.json",
    pin: { bundled: true },
    limits: { maxFiles: 7, maxReadBytes: 8 },
  };
  const indexes = { suggest: prefix("labels", "label", { order: ["id"] }) };
  const config = {
    indexes,
    auxiliary: { tags: all("code"), synonyms: lookup("code", { order: ["code"] }) },
    source: { catalog, version: "1" },
    schema: "main",
    table: "labels",
    destination,
    outDir,
    tables: { labels: { layout: { zstdLevel: 5 } } },
  };
  const paths = [];
  const files = async (path) => {
    paths.push(path);
    return new Uint8Array(await readFile(join(outDir, path))).buffer;
  };
  const load = async () => JSON.parse(await readFile(join(outDir, "data/v.json")));
  await build(config);
  const manifest = await load();
  const layout = layoutIn(manifest);
  assert.deepEqual(layout.zstd.labels, { defaultLevel: 3, level: 5 });
  assert.equal(layout.zstd.tags.level, 3);
  assert.equal(layout.directories, undefined);
  assert.equal(layout.bounds.labels.length, layout.allocation.labels);
  const warn = t.mock.method(console, "warn", () => {});
  const client = await createClient(config, { files });
  assert.deepEqual(paths, ["data/v.json"]);
  assert.deepEqual(await client.suggest(""), []);
  assert.equal((await client.suggest("a".repeat(632)))[0].id, 3);
  assert.deepEqual(await client.suggest("ZZZ"), []);
  paths.length = 0;
  assert.deepEqual(
    (await client.suggest("𠮷田")).map((r) => r.id),
    [1, 2, 5],
  );
  assert.ok(paths.length >= 2 && paths.length < layout.bounds.labels.length);
  assert.deepEqual(
    (await client.suggest("𠮷")).map((r) => r.id),
    [1, 2, 5, 7],
  );
  assert.deepEqual(
    (await client.suggest("東")).map((r) => r.id),
    [4, 8],
  );
  assert.deepEqual(
    (await client.suggest("𠮷", { limit: 3 })).map((r) => r.id),
    [1, 2, 5],
  );
  assert.deepEqual(await client.tags.all(), [{ code: "tag" }]);
  assert.deepEqual(await client.synonyms.get("id"), [{ code: "id" }]);
  await assert.rejects(
    createClient(config, {
      files,
      manifest: manifestOf({ ...layout, bounds: { labels: [] } }),
    }),
    /bounds/,
  );
  for (const tables of [
    { unknown: { layout: { zstdLevel: 1 } } },
    { labels: { layout: { zstdLevel: 23 } } },
  ])
    await assert.rejects(build({ ...config, tables }), /unknown layout|zstdLevel/);
  assert.deepEqual(await load(), manifest);
  const pinned = (version) => ({
    indexes,
    destination: { ...destination, limits: { maxReadBytes: 4 }, host: objectStorage(), pin: { version } },
    outDir,
    source: { version, files: [join(outDir, "src.parquet")] },
  });
  // Same byte length and rows, different pinned versions. Directory paths use UTF-8 hex.
  const older = pinned("版/1");
  const current = pinned("版/2");
  const objects = new Map();
  const put = async (name, data) => objects.set(name, Uint8Array.from(data).buffer);
  const published = { indexes, destination: { ...current.destination, pin: { current: true } } };
  const remote = {
    async files(name) {
      paths.push(name);
      if (!objects.has(name)) throw Error("missing object " + name);
      return objects.get(name);
    },
  };
  const pointer = () => JSON.parse(new TextDecoder().decode(objects.get("current.json"))).versions[0];
  const point = (selected) => put("current.json", Buffer.from(JSON.stringify({ format: 1, versions: [selected] })));
  const inline = await build({
    ...older,
    destination: { ...older.destination, limits: destination.limits },
  });
  await inline.publish(put);
  const original = pointer();
  assert.deepEqual(original.preload, {});
  // A stale hint requests a missing directory. Inline bounds remain authoritative.
  await point({ ...original, preload: { parquet: ["labels"] } });
  const extra = await createClient(published, remote);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /preload.*manifest/);
  await point(original);
  await build(older);
  const previousPage = await files("data/parquet/labels/list.0.json");
  const built = await build(current);
  await assert.rejects(
    built.publish(async (k, v) => {
      if (k.endsWith(".parquet")) throw Error("upload failed");
      await put(k, v);
    }),
    /upload failed/,
  );
  assert.deepEqual(pointer(), original);
  await built.publish(put);
  const active = pointer();
  assert.deepEqual(active.preload, { parquet: ["labels"] });
  assert.equal(active.sourceVersion, "版/2");
  // The original client still reads only its pinned build after the switch.
  assert.deepEqual(await extra.suggest("東"), await client.suggest("東"));
  const base = "builds/" + active.revision + "/";
  const path = "data/parquet/labels/list.0.json";
  paths.length = 0;
  const standalone = await createClient(published, remote);
  assert.deepEqual(paths, ["current.json", base + "data/v.json", base + path]);
  assert.equal(warn.mock.callCount(), 1);
  const reused = await createClient(published, {
    ...remote,
    manifest: await loadManifest(published, remote),
  });
  assert.deepEqual(await reused.suggest("東"), await client.suggest("東"));
  assert.equal(warn.mock.callCount(), 1);
  // Rolling back is a single pointer write. An existing reader stays pinned.
  const keys = [...objects.keys()];
  await point(original);
  const rolledBack = await createClient(published, remote);
  assert.deepEqual(await rolledBack.suggest("東"), await extra.suggest("東"));
  assert.deepEqual([...objects.keys()], keys);
  assert.equal(pointer().revision, original.revision);
  await point({ ...active, preload: {} });
  paths.length = 0;
  const missing = await createClient(published, remote);
  assert.deepEqual(paths, ["current.json", base + "data/v.json"]);
  assert.equal(warn.mock.callCount(), 2);
  assert.deepEqual(await missing.suggest("𠮷"), await standalone.suggest("𠮷"));
  assert.equal(paths.filter((p) => p === base + path).length, 1);
  assert.equal(previousPage.byteLength, (await files(path)).byteLength);
  await assert.rejects(async () => {
    const stale = await createClient(current, {
      files: (p) => (p === path ? Promise.resolve(previousPage) : files(p)),
    });
    await stale.suggest("𠮷");
  }, /version/);
  assert.deepEqual(
    (await standalone.suggest("𠮷")).map((r) => r.id),
    [1, 2, 5, 7],
  );
});

test("prefix directory primes page zero, retries a missing page and caches all pages", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "prefix-pages-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const source = join(outDir, "src.parquet");
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    await db.run(`copy (
      select repeat('a',4100) || lpad(if(i between 220 and 269,220,i)::varchar,3,'0') as label, i::int as id
      from range(280) t(i) order by i desc
    ) to '${source}' (format parquet)`);
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  const config = {
    indexes: { suggest: prefix("labels", "label", { order: ["id"] }) },
    destination: {
      host: workersAssets(),
      path: "data",
      manifest: "v.json",
      pin: { bundled: true },
      limits: { maxFiles: 300, maxFile: 1024 ** 2, maxReadBytes: 4 },
    },
    outDir,
    source: { version: "1", files: [source] },
  };
  await build(config);
  const manifest = JSON.parse(await readFile(join(outDir, "data/v.json")));
  const info = layoutIn(manifest).directories.labels;
  const key = (n) => "a".repeat(4100) + String(n).padStart(3, "0");
  assert.equal(info.files, 280);
  assert.equal(info.pages.length, 3);
  assert.equal(manifest.files, 284);
  const own = engineIn("data", manifest);
  const page = (i) => own + "/labels/list." + i + ".json";
  const paths = [];
  let fault = "missing";
  const io = {
    async files(path) {
      paths.push(path);
      if (path === page(1) && fault) {
        if (fault === "missing") return null;
        const bytes = await readFile(join(outDir, path));
        if (fault === "short") return Uint8Array.from(bytes.subarray(1)).buffer;
        const data = JSON.parse(bytes);
        data[0] = "2";
        return new TextEncoder().encode(JSON.stringify(data)).buffer;
      }
      return Uint8Array.from(await readFile(join(outDir, path))).buffer;
    },
  };
  for (const [i, p] of info.pages.entries()) {
    assert.equal((await readFile(join(outDir, page(i)))).length, p.bytes);
    assert.ok(p.bytes <= 1024 * 1024);
  }
  assert.equal(info.pages[0].first, 0);
  assert.equal(info.pages[1].max, key(220));
  assert.equal(info.pages[2].min, key(220));
  // Verify parallel starts, not just an identical set of files after the fact.
  async function parallel(expected, run) {
    const started = [];
    const gate = Promise.withResolvers();
    let first = [];
    const result = run({
      async files(path) {
        if (expected.includes(path)) {
          if (!started.length)
            setImmediate(() => {
              first = started.slice().sort();
              gate.resolve();
            });
          started.push(path);
          await gate.promise;
        }
        return io.files(path);
      },
    });
    const value = await result;
    assert.deepEqual(first, expected);
    return value;
  }
  const client = await parallel([page(0)], (source) =>
    createClient(config, { ...source, manifest }),
  );
  assert.deepEqual(paths, [page(0)]);
  paths.length = 0;
  assert.deepEqual(await client.suggest(key(0)), [{ label: key(0), id: 0 }]);
  assert.deepEqual(paths, [own + "/labels/0.parquet"]);
  paths.length = 0;
  await assert.rejects(client.suggest(key(160)), { code: "SDB_MISSING_FILE" });
  assert.deepEqual(paths, [page(1)]);
  fault = "short";
  await assert.rejects(client.suggest(key(160)), { code: "SDB_READ_FAILED" });
  fault = "version";
  await assert.rejects(client.suggest(key(160)), /version/);
  fault = null;
  paths.length = 0;
  assert.deepEqual(await client.suggest(key(160)), [{ label: key(160), id: 160 }]);
  assert.deepEqual(paths, [page(1), own + "/labels/160.parquet"]);
  paths.length = 0;
  const expected = Array.from({ length: 50 }, (_, i) => 220 + i);
  const tied = async (c) => (await c.suggest(key(220))).map((r) => r.id);
  assert.deepEqual(await tied(client), expected);
  assert.deepEqual(
    paths.filter((p) => p.endsWith(".json")),
    [page(2)],
  );
  paths.length = 0;
  assert.deepEqual(await tied(client), expected);
  assert.deepEqual(paths, []);

  const result = await parallel([page(1), page(2)], async (source) =>
    tied(await createClient(config, source)),
  );
  assert.deepEqual(result, expected);
  // Clients that share memory read each page of the file list once per version.
  const memory = new Map();
  const fresh = async () => (await createClient(config, { ...io, memory })).suggest(key(160));
  fault = "missing";
  await assert.rejects(fresh(), { code: "SDB_MISSING_FILE" });
  fault = null;
  assert.equal((await fresh())[0].id, 160);
  paths.length = 0;
  assert.equal((await fresh())[0].id, 160);
  assert.deepEqual(paths, [own + "/labels/160.parquet"]);

  // 280 partitions plus three pages would exceed the remaining slots.
  config.destination.limits.maxFiles = 282;
  const { fileBudget, engines } = await build(config);
  assert.ok(fileBudget.used <= 282);
  assert.equal(engines.parquet.directories, 2);
  assert.deepEqual(fileBudget.constrained.labels, { requested: 280, planned: 140 });
  assert.deepEqual(await tied(await createClient(config, io)), expected);
});
