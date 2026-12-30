import { objectStorage } from "static-db-builder/host/object-storage";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { layoutIn, manifestOf, parquetTarget } from "./manifest.mjs";
import { encodePointer } from "../dist/core/transport.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DuckDBInstance } from "@duckdb/node-api";
import { table, text } from "static-db-builder";
import { exact, inverted, parquet } from "static-db-builder/engine/parquet/client";
import { createClient as open, loadManifest } from "static-db-builder/client";
import { readFrom } from "../dist/core/client.js";
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals";
import { build, defaultPlanner } from "static-db-builder/engine/parquet/internals";

const destination = {
  host: objectStorage(),
  path: "objects/r1",
  manifest: "index.json",
  pin: { version: "r1" },
};
const match = { key: (q) => q, accept: () => true, order: ["id"] };
const items = table({ id: text(), label: text(), zone: text() });
const indexes = {
  byName: exact("label", match),
  byText: inverted(items.label, { document: items.id, filterBy: items.zone }),
};
const auxiliary = { zones: { kind: "plain", order: ["zone"] } };

test("configuration selects a planner and whole tables with no schema file", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "sdb-client-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const catalog = join(outDir, "input.db");
  const instance = await DuckDBInstance.create(catalog);
  const db = await instance.connect();
  try {
    await db.run(
      "create table items as select * from (values ('1','ABAB','west'),('2','ABC','east'),('3','XYZ','east')) t(id,label,zone); create table zones as select distinct zone from items",
    );
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  const calls = [];
  const planner = {
    plan(...args) {
      const tables = defaultPlanner.plan(...args);
      tables.byName.buckets = 7;
      return tables;
    },
    write(ctx) {
      calls.push("write");
      return defaultPlanner.write(ctx);
    },
    open(...args) {
      calls.push("open");
      return defaultPlanner.open(...args);
    },
  };
  const config = {
    indexes,
    auxiliary,
    destination,
    source: { catalog, version: "r1" },
    schema: "main",
    table: "items",
    outDir,
    planner,
  };
  await build(config);
  const paths = [];
  const files = async (path) => {
    paths.push(path);
    try {
      return new Uint8Array(await readFile(join(outDir, path))).buffer;
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  };
  const client = await createClient(config, { files });
  assert.deepEqual(calls, ["write", "open"]);
  assert.equal(paths.length, 1);
  const [a, b] = await Promise.all([client.zones.all(), client.zones.all()]);
  assert.deepEqual(a, [{ zone: "east" }, { zone: "west" }]);
  assert.deepEqual(a, b);
  assert.equal(paths.length, 2);
  assert.equal((await client.byName("ABC"))[0].id, "2");
  const { terms, matches } = client.byText;
  const found = await terms("ABAB");
  assert.deepEqual(found.map((term) => [term.text, term.df]).sort(), [
    ["AB", 2],
    ["BA", 1],
  ]);
  // DuckDB ln and Math.log can differ by a final bit.
  for (const { df, idf } of found) assert.ok(Math.abs(idf - Math.log(3 / df)) < 1e-14);
  const row = { id: "1", label: "ABAB", zone: "west" };
  assert.deepEqual(await matches(found, { where: { zone: "west" } }), [{ row, terms: found }]);
  const manifest = await loadManifest({ destination }, { files });
  assert.equal(layoutIn(manifest).tables.byName.buckets, 7);
  // Field order participates in the published revision digest.
  assert.deepEqual(Object.keys(layoutIn(manifest).tables["byText.hot"]), [
    "kind",
    "column",
    "group",
    "nullBucket",
    "blankValues",
    "buckets",
    "hash",
  ]);
  await assert.rejects(
    createClient(config, { manifest: { ...manifest, sourceVersion: "r2" }, files }),
    /invalid index version/,
  );
  await assert.rejects(
    createClient(config, { manifest: manifestOf({ ...layoutIn(manifest), columns: {} }), files }),
    /missing columns/,
  );
  layoutIn(manifest).columns.zones[0][1] = "INT64";
  const invalid = await createClient(config, { manifest, files });
  await assert.rejects(invalid.zones.all(), /incompatible columns/);
});

test("reject a thenable search name and retry failed reads", async () => {
  const { plan, layoutOf } = await import("static-db-builder/engine/parquet/internals");
  const only = { byName: indexes.byName };
  const target = parquetTarget(destination);
  const manifest = manifestOf({
    ...layoutOf(plan(only), "r1", target, () => 1),
    columns: { byName: [] },
  });
  let tries = 0;
  const files = async () => {
    if (!tries++) throw Error("offline");
    return null;
  };
  const db = await createClient({ indexes: only, destination }, { manifest, files });
  await assert.rejects(db.byName("q"), /offline/);
  await assert.rejects(db.byName("q"), /Missing index file .*byName/);
  await assert.rejects(db.byName("q"), /Missing index file/);
  assert.equal(tries, 3);
  const invalid = { then: indexes.byName };
  await assert.rejects(
    createClient(
      { indexes: invalid, destination },
      {
        manifest: manifestOf({
          ...layoutOf(plan(invalid), "r1", target, () => 1),
          columns: { then: [] },
        }),
        files,
      },
    ),
    /reserved client member/,
  );
});

test("a URL reads part of a file, also when the server ignores Range", async () => {
  const file = new Uint8Array([0, 1, 2, 3, 4, 5]);
  const seen = [];
  const answer = (status, body) => async (url, { headers }) => {
    seen.push([url, headers.Range]);
    return new Response(body, { status });
  };
  const read = async (status, body) => [
    ...new Uint8Array(await readFrom("https://a.test/b", answer(status, body)).range("c", 2, 3)),
  ];
  assert.deepEqual(await read(206, file.slice(2, 5)), [2, 3, 4]);
  assert.deepEqual(await read(200, file), [2, 3, 4]);
  assert.deepEqual(seen[0], ["https://a.test/b/c", "bytes=2-4"]);
  await assert.rejects(read(206, file.slice(2, 4)), /short range of c/);
  await assert.rejects(read(404, ""), /404 c/);
});

test("from reads the bucket of a Worker", async () => {
  const seen = [];
  let failures = 0;
  const { files, range } = readFrom({
    async get(key, options) {
      seen.push([key, options]);
      if (key === "down" || (key === "once" && !failures++)) throw Error("busy");
      const body = new Uint8Array([0, 1, 2, 3]);
      const { offset = 0, length = 4 } = options?.range ?? {};
      // R2 shortens a range that goes past the end.
      return key === "none" ? null : new Response(body.slice(offset, offset + length));
    },
  });
  assert.deepEqual([...new Uint8Array(await files("a/b"))], [0, 1, 2, 3]);
  assert.deepEqual([...new Uint8Array(await range("a/b", 1, 2))], [1, 2]);
  assert.deepEqual(seen, [["a/b", undefined], ["a/b", { range: { offset: 1, length: 2 } }]]);
  assert.equal(await files("none"), null);
  await assert.rejects(range("none", 0, 1), { code: "SDB_MISSING_FILE" });
  await assert.rejects(range("a", 3, 2), { code: "SDB_READ_FAILED" });
  await assert.rejects(files("down"), (error) => {
    assert.equal(error.cause.message, "busy");
    return error.code === "SDB_READ_FAILED" && error.message === "busy";
  });
  assert.equal(seen.filter(([key]) => key === "down").length, 2);
  // A read that fails for a moment is tried again.
  assert.deepEqual([...new Uint8Array(await range("once", 1, 2))], [1, 2]);
  await assert.rejects(files("../a"), { code: "SDB_INVALID_ARGUMENT" });
});

test("clients that share memory read the manifest once", async () => {
  const engine = { name: "fake", format: 1, open: async () => ({ indexes: { items: {} } }) };
  const manifest = {
    ...manifestOf({ version: "r1" }),
    engines: { fake: { format: 1, metadata: {} } },
  };
  const search = {
    indexes: { items: { engine } },
    destination: { ...destination, host: workersAssets(), pin: { bundled: true } },
  };
  let reads = 0;
  let down = true;
  const files = async () => {
    reads++;
    return down ? null : new TextEncoder().encode(JSON.stringify(manifest)).buffer;
  };
  const io = { files, memory: new Map() };
  await assert.rejects(open(search, io), { code: "SDB_MISSING_FILE" });
  down = false;
  await open(search, io);
  await open(search, io);
  assert.equal((await loadManifest(search, io)).sourceVersion, "r1");
  assert.equal(reads, 2);
  await assert.rejects(open(search, { ...io, maxAge: -1 }), /maxAge/);
});

test("cache keeps the files of a version, and waitUntil takes the work after the response", async () => {
  const engine = {
    name: "fake",
    format: 1,
    open: async (_, { files, range }) => ({
      indexes: { items: { all: () => files("all"), part: (from) => range("all", from, 2) } },
    }),
  };
  const bytes = (text) => new TextEncoder().encode(text).buffer;
  const text = (data) => new TextDecoder().decode(data);
  const versionOf = (letter) => letter.repeat(64);
  let current = "a";
  let reads = [];
  const contentOf = (path) => {
    if (path.startsWith("current"))
      return encodePointer({ sourceVersion: current, revision: versionOf(current), preload: {} }).buffer;
    const letter = path.split("/")[1][0];
    if (!path.endsWith(".json")) return bytes(letter + "123");
    const engines = { fake: { format: 1, metadata: {} } };
    return bytes(JSON.stringify({ ...manifestOf({ version: letter }), revision: versionOf(letter), engines }));
  };
  const from = {
    async get(path, { range: { offset, length } = { offset: 0 } } = {}) {
      reads.push(path);
      return new Response(contentOf(path).slice(offset, length && offset + length));
    },
  };
  const search = {
    indexes: { items: { engine } },
    destination: { ...destination, host: objectStorage(), pin: { current: true } },
  };
  const stored = new Map();
  const cache = {
    match: async (url) => stored.get(url)?.clone(),
    put: async (url, response) => void stored.set(url, response),
  };
  const ask = async (options) => {
    reads = [];
    const { items } = await open(search, { from, ...options });
    const found = [await items.all(), await items.part(0), await items.part(2)].map(text);
    return { found, reads: reads.length };
  };
  const answer = { found: ["a123", "a1", "23"], reads: 5 };
  assert.deepEqual(await ask({ cache }), answer);
  // Another process reads only which version is in use.
  assert.deepEqual(await ask({ cache }), { ...answer, reads: 1 });
  assert.equal(stored.size, 4);
  for (const [url, response] of stored) {
    assert.match(url, /^https:\/\/static-db-builder.invalid\/builds\/a{64}\//);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "public, max-age=86400");
  }
  current = "b";
  assert.deepEqual((await ask({ cache })).found, ["b123", "b1", "23"]);

  // A cache that fails does not change the answer.
  current = "a";
  const fail = () => {
    throw Error("no cache");
  };
  const failing = { match: fail, put: fail };
  assert.deepEqual(await ask({ cache: failing }), answer);
  assert.deepEqual(await ask({ cache: { match: async () => {}, put: async () => fail() } }), answer);

  // A write that stopped halfway is read from the storage and written again.
  for (const length of [0, 1]) {
    for (const [url, response] of stored) {
      const part = (await response.clone().arrayBuffer()).slice(0, length);
      stored.set(url, new Response(part, response));
    }
    assert.deepEqual(await ask({ cache }), answer);
    assert.deepEqual(await ask({ cache }), { ...answer, reads: 1 });
  }

  // A write that never ends delays the answer only without waitUntil.
  const work = [];
  const waitUntil = (promise) => work.push(promise);
  const slow = { match: async () => undefined, put: () => new Promise(() => {}) };
  assert.deepEqual(await ask({ cache: slow, waitUntil }), answer);
  assert.equal(work.length, 4);

  const unbound = {
    waitUntil() {
      throw TypeError("Illegal invocation");
    },
  };
  await assert.rejects(ask({ cache: slow, ...unbound }), {
    code: "SDB_INVALID_ARGUMENT",
    message: /Pass waitUntil as \(work\) => ctx.waitUntil\(work\).*Illegal invocation/,
  });

  // The first request after maxAge gets the version in memory, and later ones the new version.
  work.length = 0;
  const kept = { memory: new Map(), maxAge: 0, waitUntil };
  await ask(kept);
  assert.equal(work.length, 0);
  current = "b";
  assert.deepEqual((await ask(kept)).found, answer.found);
  await Promise.all(work);
  assert.deepEqual((await ask(kept)).found, ["b123", "b1", "23"]);
  await Promise.all(work);

  // A failed lookup keeps the version in memory.
  work.length = 0;
  const { get } = from;
  from.get = async (path, options) => (path.startsWith("current") ? fail() : get(path, options));
  assert.deepEqual((await ask(kept)).found, ["b123", "b1", "23"]);
  await Promise.all(work);
  assert.deepEqual((await ask(kept)).found, ["b123", "b1", "23"]);
  from.get = get;

  // The same searches on another bucket never get the version of this one from memory.
  const shared = { memory: new Map() };
  current = "a";
  assert.deepEqual((await ask(shared)).found, answer.found);
  current = "b";
  assert.deepEqual((await ask(shared)).found, answer.found);
  assert.deepEqual((await ask({ ...shared, from: { get } })).found, ["b123", "b1", "23"]);

  const invalid = { code: "SDB_INVALID_ARGUMENT" };
  await assert.rejects(ask({ cache: {} }), { ...invalid, message: /cache must be a Cache/ });
  for (const other of [{ from: "https://a.test/" }, { from: undefined, files: async () => null }])
    await assert.rejects(ask({ cache, ...other }), { ...invalid, message: /cache needs from to be a bucket/ });

  // The manifest of an index that is not versioned changes under the same path.
  stored.clear();
  const site = {
    indexes: search.indexes,
    destination: { ...destination, host: workersAssets(), path: "builds", pin: { bundled: true } },
  };
  let version = "1";
  const bucket = { get: async () => new Response(JSON.stringify(manifestOf({ version }))) };
  await loadManifest(site, { from: bucket, cache });
  version = "2";
  assert.equal((await loadManifest(site, { from: bucket, cache })).sourceVersion, "2");
  assert.equal(stored.size, 0);
  await assert.rejects(ask({ waitUntil: work }), { ...invalid, message: /waitUntil must be a function/ });
});

test("onRead hears of the file that names the version in use, with and without memory", async () => {
  const engine = { name: "fake", format: 1, open: async () => ({ indexes: { items: {} } }) };
  const revision = "a".repeat(64);
  const manifest = {
    ...manifestOf({ version: "r1" }),
    revision,
    engines: { fake: { format: 1, metadata: {} } },
  };
  const search = {
    indexes: { items: { engine } },
    destination: { ...destination, host: objectStorage(), pin: { current: true } },
  };
  const files = async (path) =>
    path.startsWith("current")
      ? encodePointer({ sourceVersion: "r1", revision, preload: {} }).buffer
      : new TextEncoder().encode(JSON.stringify(manifest)).buffer;
  for (const memory of [undefined, new Map()]) {
    const heard = [];
    const times = [];
    const onRead = (path, bytes, { start, end }) => {
      assert.ok(bytes > 0);
      heard.push(path);
      times.push(start, end);
    };
    await open(search, { files, memory, onRead });
    // The manifest waits for the file that names its version.
    assert.equal(heard.length, 2);
    assert.match(heard[0], /^current/);
    assert.ok(heard[1].endsWith(destination.manifest));
    assert.deepEqual(times, [...times].sort((a, b) => a - b));
  }
});

test("createClient needs one place to read from, and keeps the credentials of a host", async () => {
  const config = { indexes: { byName: indexes.byName }, destination };
  const invalid = (options, message) =>
    assert.rejects(open(config, options), { code: "SDB_INVALID_ARGUMENT", message });
  await invalid({}, /from must be a URL, a bucket/);
  await invalid({ from: undefined }, /from must be a URL, a bucket/);
  await invalid({ from: "/", files: async () => null }, /not both/);
  await invalid({ from: { delivery: "bundled" } }, /from needs a host that sdb deploy uploads to/);

  // An index that ships with the site is read from its root. Other places are not known.
  const site = {
    indexes: { items: parquet(items, { byId: exact(items.id) }) },
    destination: { ...destination, host: workersAssets() },
  };
  const urls = [];
  const fetch = async (url) => (urls.push(url), new Response("", { status: 404 }));
  const missing = { code: "SDB_MISSING_FILE" };
  await assert.rejects(open(site, { fetch }), missing);
  await assert.rejects(loadManifest(site, { from: "/app", fetch }), missing);
  assert.equal(urls[0][0] + urls[0].at(-1), "/n");
  assert.equal(urls[1], "/app" + urls[0]);
  await assert.rejects(open(site, { from: undefined, fetch }), /from must be a URL, a bucket/);

  // A misspelled option is not ignored.
  await invalid({ from: "/", memry: new Map() }, /unknown client option memry. Use one of: from, /);
  await invalid({ from: "/", maxage: 5 }, /unknown client option maxage/);
  for (const memory of [{}, null, new WeakMap()])
    await invalid({ from: "/", memory }, /memory must be a Map/);
  await invalid({ from: "/", maxAge: -1 }, /maxAge must be/);
  await invalid("/", /options of a client must be an object/);

  // Only a page can read from the root of its site.
  const outside = { code: "SDB_INVALID_ARGUMENT", message: /outside a browser. Pass from with the whole URL/ };
  await assert.rejects(open(site), outside);
  await assert.rejects(loadManifest(site, { from: "/app" }), outside);

  let opened = 0;
  const host = {
    delivery: "versioned",
    storage: (use) => (opened++, assert.equal(use, "search"), { read: async () => null }),
  };
  for (let i = 0; i < 2; i++)
    await assert.rejects(loadManifest(config, { from: host }), { code: "SDB_MISSING_FILE" });
  assert.equal(opened, 1);
});

test("errors of the client have codes", async () => {
  const code = (expected) => (error) => error.name === "SdbError" && error.code === expected;
  const answer = (status) => async () => new Response("", { status });
  const range = (status) => readFrom("https://a.test", answer(status)).range("c", 0, 1);
  await assert.rejects(range(404), code("SDB_MISSING_FILE"));
  await assert.rejects(range(503), code("SDB_READ_FAILED"));
  await assert.rejects(range(206), code("SDB_READ_FAILED"));
  await assert.rejects(readFrom("https://a.test", answer(503)).files("c"), code("SDB_READ_FAILED"));

  // No answer, and an answer that stops in the middle.
  const cause = new TypeError("fetch failed");
  const failing = [
    async () => Promise.reject(cause),
    () => {
      throw cause;
    },
    async () => ({ ok: true, status: 206, arrayBuffer: async () => Promise.reject(cause) }),
  ];
  for (const [fetch, from] of failing.flatMap((f) => [[f, "https://a.test"], [f, "/app"]])) {
    const { files, range } = readFrom(from, fetch);
    const failed = { code: "SDB_READ_FAILED", message: "Cannot read c: fetch failed", cause };
    if (fetch !== failing[2]) await assert.rejects(files("c"), failed);
    await assert.rejects(range("c", 0, 1), failed);
  }

  const { plan, layoutOf } = await import("static-db-builder/engine/parquet/internals");
  const only = { byName: indexes.byName };
  const layout = layoutOf(plan(only), "r1", parquetTarget(destination), () => 1);
  const manifest = manifestOf({ ...layout, columns: { byName: [] } });
  const files = async () => null;
  const open = (m) => createClient({ indexes: only, destination }, { manifest: m, files });
  await assert.rejects((await open(manifest)).byName("q"), code("SDB_MISSING_FILE"));
  await assert.rejects(open(undefined), code("SDB_MISSING_FILE"));
  await assert.rejects(open({ ...manifest, format: 1 }), code("SDB_INCOMPATIBLE_INDEX"));
  await assert.rejects(open({ ...manifest, engines: {} }), code("SDB_INCOMPATIBLE_INDEX"));
});
