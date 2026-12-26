import { engineIn } from "./manifest.mjs";
import { objectStorage } from "static-db-builder/host/object-storage";
import { workersAssets } from "static-db-builder/host/workers-assets";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { DuckDBInstance } from "@duckdb/node-api";
import { table, text } from "../dist/core/logical.js";
import { wordsOf } from "../dist/plugins/engine/pagefind/words.js";
import { pagefind } from "static-db-builder/engine/pagefind/client";
import { scan } from "./scan-engine.mjs";

const t = table({ id: text(), title: text(), kind: text(), hidden: text() });
const opts = { fields: [t.title], filterBy: [t.kind], select: [t.id], language: "en" };
async function setup(t, engine) {
  const out = await mkdtemp(join(tmpdir(), "sdb-article-"));
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  t.after(async () => {
    db.closeSync();
    instance.closeSync();
    await rm(out, { recursive: true, force: true });
  });
  await db.run(`create table articles as select * from (values
  ('first','Map','a','secret'),
  ('second','Map','b','hidden')) as t(id,title,kind,hidden)`);
  const layout = await engine.write({
    db,
    rows: "articles",
    out,
    limits: { maxFile: 1000000, maxReadBytes: 65536 },
  });
  const files = async (path) => Uint8Array.from(await readFile(join(out, path))).buffer;
  return {
    out,
    layout,
    client: engine.bind({
      layout,
      files,
      baseURL: pathToFileURL((await realpath(out)) + "/").href,
    }),
  };
}

test("Pagefind rejects conditions that would be ignored", async () => {
  const { request } = await import("../dist/plugins/engine/pagefind/articles.js");
  for (const options of [{ where: null }, { where: "" }, { where: false }, { top: 1 }, { where: { lang: 1 } }])
    assert.throws(() => request(["lang"], options), { code: "SDB_INVALID_ARGUMENT" });
  assert.deepEqual(request(["lang"], { where: undefined }).filters, []);
});

test("Pagefind emits a real bundle and keeps projected data out of the index", async (context) => {
  const engine = pagefind(t, { ...opts, projection: "grouped" });
  assert.deepEqual(Object.keys(engine.settings), ["required", "automatic", "tunable"]);
  const { out, client } = await setup(context, engine);
  assert.ok((await readFile(join(out, "pagefind.js"))).length > 0);
  await assert.rejects(readFile(join(out, "rows.json")), { code: "ENOENT" });
  assert.deepEqual(JSON.parse(await readFile(join(out, "rows-1.json"), "utf8")), [
    { id: "second" },
  ]);
  // A non-selected projection is not required, even during warmup.
  await rm(join(out, "rows-0.json"));
  // Stand in for the browser at the Pagefind API boundary only.
  await writeFile(
    join(out, "pagefind.js"),
    `export const createInstance = ({basePath}) => ({
    init(){},preload(){},
    async search(q,{filters}){
      if(basePath+"pagefind.js"!==import.meta.url||filters.kind!=="b") throw Error("incorrect version or filter");
      return {results:[{data:async()=>({raw_url:"/1"})},{data(){throw Error("past limit")}}]};
    }
  })`,
  );
  await client.search.warmup();
  await client.search.preload("ma");
  assert.deepEqual(await client.search("map", { limit: 1, where: { kind: "b" } }), [
    { row: { id: "second" } },
  ]);
});

test("Article adapters reject columns from other tables", () => {
  const foreign = table({ title: text() });
  assert.throws(() => pagefind(t, { ...opts, fields: [foreign.title] }), /different table/);
});

import { build } from "static-db-builder/engine/parquet/internals";
import { csv } from "static-db-builder/source/csv";
import { createClient } from "static-db-builder/client";
import { parquet, exact, prefix } from "static-db-builder/engine/parquet/client";

test("one snapshot supports Parquet, Pagefind and another engine and rejects stale selectors", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-article-bundle-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const sourceFile = join(root, "articles.csv");
  await writeFile(sourceFile, "id,title,kind,hidden\nfirst,Map,a,secret\nsecond,Map,b,hidden\n");
  const outDir = join(root, "public");
  const config = {
    indexes: {
      metadata: parquet(t, { byId: exact(t.id) }),
      articles: scan(t, opts),
      pages: pagefind(t, opts),
    },
    destination: {
      host: workersAssets(),
      path: "data",
      manifest: "manifest.json",
      pin: { bundled: true },
    },
    outDir,
    source: csv(sourceFile, { snapshotDir: join(root, "cache") }),
  };
  await build(config);
  const io = { files: async (path) => Uint8Array.from(await readFile(join(outDir, path))).buffer };
  const db = await createClient(config, io);
  assert.deepEqual(await db.articles.search("Map", { limit: 1, where: { kind: "b" } }), [
    { row: { id: "second" } },
  ]);
  assert.equal((await db.metadata.byId("second"))[0].kind, "b");
  const written = JSON.parse(await readFile(join(outDir, "data/manifest.json"), "utf8"));
  assert.deepEqual(
    JSON.parse(await readFile(join(engineIn(join(outDir, "data"), written, "pagefind"), "pages/rows.json"), "utf8")),
    [{ id: "first" }, { id: "second" }],
  );
  await assert.rejects(
    createClient(
      { ...config, indexes: { articles: scan(t, { ...opts, fields: [t.hidden] }) } },
      io,
    ),
    /incompatible engine/,
  );
});

test("native output participates in query replay, budgets and immutable publication", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-native-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "articles.csv");
  const input = join(root, "queries.jsonl");
  const outDir = join(root, "public");
  await writeFile(path, "id,title,kind,hidden\nfirst,Map,a,secret\nsecond,Map,b,hidden\n");
  await writeFile(input, JSON.stringify("map"));
  const destination = {
    host: objectStorage(),
    path: "data",
    manifest: "manifest.json",
    pin: { version: "v1" },
  };
  const config = {
    indexes: { articles: scan(t, opts) },
    source: {
      async snapshot(ctx) {
        return {
          ...(await csv(path, { snapshotDir: join(root, "cache") }).snapshot(ctx)),
          version: "v1",
        };
      },
    },
    destination,
    outDir,
    check: { compare: {
      reference: false,
      inputs: [input],
      async answer(db, q) {
        const hits = await db.articles.search(q, { limit: 1, where: { kind: "b" } });
        assert.deepEqual(hits, [{ row: { id: "second" } }]);
        return hits;
      },
    } },
  };
  const built = await build(config);
  const store = new Map();
  await built.publish(async (k, v) => store.set(k, Uint8Array.from(v).buffer));
  assert.equal([...store.keys()].at(-1), "current.json");
  const client = await createClient(
    { ...config, destination: { ...destination, pin: { current: true } } },
    { files: async (k) => store.get(k) },
  );
  await config.check.compare.answer(client, "map");
  const previous = await readFile(join(outDir, "data", "manifest.json"));
  await assert.rejects(
    build({ ...config, destination: { ...destination, limits: { maxFiles: 1 } } }),
    /file count|budget|limit/,
  );
  await assert.rejects(
    build({
      ...config,
      check: { compare: {
        ...config.check.compare,
        answer() {
          throw Error("rejected candidate");
        },
      } },
    }),
    /rejected candidate/,
  );
  assert.deepEqual(await readFile(join(outDir, "data", "manifest.json")), previous);
});

test("focus warmup is scoped, removable and shared with the first query", async (context) => {
  const engine = pagefind(t, opts);
  assert.equal(engine.settings.automatic.init, "focus");
  const { out, client } = await setup(context, engine);
  await writeFile(
    join(out, "pagefind.js"),
    `
    export const createInstance = () => ({
      calls: 0,
      async init(){ this.calls++; await new Promise(resolve => setTimeout(resolve, 5)); this.ready=true; },
      async search(){ if(!this.ready) throw Error("query raced init"); return {results:[]}; }
    });
  `,
  );
  const field = new EventTarget();
  const detach = client.attach(field);
  detach();
  field.dispatchEvent(new Event("focus"));
  assert.equal((await client.native()).calls, 0);
  client.attach(field);
  field.dispatchEvent(new Event("focus"));
  field.dispatchEvent(new Event("focus"));
  assert.deepEqual(await client.search("map"), []);
  await client.search.warmup();
  assert.equal((await client.native()).calls, 1);
});

test("a failed focus warmup does not prevent normal search", async (context) => {
  const { out, client } = await setup(context, pagefind(t, opts));
  await writeFile(
    join(out, "pagefind.js"),
    `
    export const createInstance = () => ({
      async init(){ throw Error("speculative init"); },
      async search(){ return {results:[{data:async()=>({raw_url:"/0"})}]}; }
    });
  `,
  );
  client.attach(Object.assign(new EventTarget(), { matches: () => true }));
  await assert.rejects(client.search.warmup(), /speculative init/);
  assert.deepEqual(await client.search("map"), [{ row: { id: "first" } }]);
});

test("Pagefind caches selected rows per client and retries failed reads", async (context) => {
  const engine = pagefind(t, opts);
  const { out, layout } = await setup(context, engine);
  await writeFile(
    join(out, "pagefind.js"),
    `export const createInstance=()=>({async search(){return {results:[0,1].map(id=>({data:async()=>({raw_url:"/"+id})}))}}})`,
  );
  const paths = [];
  const client = engine.bind({
    layout,
    baseURL: pathToFileURL((await realpath(out)) + "/").href,
    files: async (path) => {
      paths.push(path);
      if (paths.length === 1) return null;
      return Uint8Array.from(await readFile(join(out, path))).buffer;
    },
  });
  const query = () => client.search("map", { limit: 1 });
  assert.deepEqual(await client.search("map", { limit: 0 }), []);
  await assert.rejects(query(), /Missing Pagefind row/);
  const expected = [{ row: { id: "first" } }];
  assert.deepEqual(await Promise.all([query(), query()]), [expected, expected]);
  assert.deepEqual(await query(), expected);
  assert.deepEqual(paths, ["rows.json", "rows.json"]);
});

test("Pagefind filters before the limit in both layouts of returned columns", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-filter-limit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  // Without the filter, the first three results are all of kind a.
  const rows = ["a1", "a2", "a3", "b1", "b2", "b3"].map((id, i) =>
    [id, ("river ".repeat(6 - i) + "stone ".repeat(i)).trim(), id[0], "x"].join(","),
  );
  const path = join(root, "input.csv");
  await writeFile(path, ["id,title,kind,hidden", ...rows].join("\n"));
  const options = { fields: [t.title], filterBy: [t.kind], select: [t.id], language: "en" };
  for (const projection of [undefined, "grouped"]) {
    const outDir = join(root, projection ?? "auto");
    const config = {
      indexes: { pages: pagefind(t, { ...options, projection }) },
      source: csv(path, { snapshotDir: join(root, "cache") }),
      outDir,
      destination: {
        host: workersAssets(),
        path: "data",
        manifest: "manifest.json",
        pin: { bundled: true },
      },
    };
    const { engines } = await build(config);
    assert.equal(engines.pagefind.layouts.pages.mode, projection ?? "single");
    const files = async (name) => Uint8Array.from(await readFile(join(outDir, name))).buffer;
    const db = await createClient(config, { files });
    for (const limit of [1, 2, 3])
      for (const kind of ["a", "b"]) {
        const where = kind === "b" ? { where: { kind } } : {};
        const hits = await db.pages.search("river", { limit, ...where });
        assert.deepEqual(
          hits.map(({ row }) => row.id),
          [1, 2, 3].slice(0, limit).map((n) => kind + n),
        );
      }
  }
});

test("Pagefind sizes UTF-8 JSON including delimiters and shares contiguous ranges", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-projections-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "input.csv");
  const ids = ["甲", "乙", "丙", "丁", "戊"];
  await writeFile(
    path,
    ["id,title,kind,hidden", ...ids.map((id) => id + ",Map,a,hidden")].join("\n"),
  );
  const bytes = (n) => Buffer.byteLength(JSON.stringify(ids.slice(0, n).map((id) => ({ id }))));
  const pages = pagefind(t, opts);
  const run = (maxReadBytes) =>
    build({
      indexes: { pages },
      source: csv(path, { snapshotDir: join(root, "cache") }),
      outDir: join(root, "public"),
      destination: {
        host: workersAssets(),
        path: "data",
        manifest: "manifest.json",
        pin: { bundled: true },
        limits: { maxReadBytes },
      },
    });
  assert.equal((await run(bytes(5))).engines.pagefind.layouts.pages.mode, "single");
  assert.equal((await run(bytes(5) - 1)).engines.pagefind.layouts.pages.mode, "grouped");
  const { layouts } = (await run(bytes(2))).engines.pagefind;
  const layout = layouts.pages;
  assert.match(layout.script, /^[0-9a-f]{64}$/);
  assert.deepEqual(layout, {
    script: layout.script,
    language: "en",
    mode: "grouped",
    files: 3,
    starts: [0, 2, 4],
    limit: bytes(2),
    bytes: bytes(5),
  });
  const written = JSON.parse(await readFile(join(root, "public/data/manifest.json"), "utf8"));
  const dir = join(engineIn(join(root, "public/data"), written, "pagefind"), "pages");
  await writeFile(
    join(dir, "pagefind.js"),
    `export const createInstance=()=>({init(){},async search(){return {results:[3,2,0,4].map(id=>({data:async()=>({raw_url:"/"+id})}))}}})`,
  );
  const reads = [];
  const client = pages.bind({
    layout,
    baseURL: pathToFileURL((await realpath(dir)) + "/").href,
    files: async (path) => {
      reads.push(path);
      const data = await readFile(join(dir, path));
      assert.ok(data.length <= bytes(2));
      return Uint8Array.from(data).buffer;
    },
  });
  await client.search.warmup();
  assert.deepEqual(reads, []);
  assert.deepEqual(
    (await client.search("map", { limit: 2 })).map((x) => x.row.id),
    ["丁", "丙"],
  );
  assert.deepEqual(reads, ["rows-2.json"]);
  assert.deepEqual(
    (await client.search("map")).map((x) => x.row.id),
    ["丁", "丙", "甲", "戊"],
  );
  assert.deepEqual(reads.sort(), ["rows-0.json", "rows-2.json", "rows-4.json"]);
});

test("single projection and native initialization overlap and feed the same query", async (context) => {
  const engine = pagefind(t, opts);
  const { out, layout } = await setup(context, engine);
  const baseURL = pathToFileURL((await realpath(out)) + "/").href;
  await writeFile(
    join(out, "pagefind.js"),
    `
 export const started=Promise.withResolvers(), finish=Promise.withResolvers()
 export const createInstance=()=>({
  init(){started.resolve();return finish.promise},
  async search(){return {results:[{data:async()=>({raw_url:"/1"})}]}}
 })`,
  );
  const init = await import(baseURL + "pagefind.js");
  const rows = Promise.withResolvers();
  let calls = 0;
  const client = engine.bind({
    layout,
    baseURL,
    files: async (path) => {
      assert.equal(path, "rows.json");
      calls++;
      return rows.promise;
    },
  });
  const ready = client.search.warmup();
  const hits = client.search("Map");
  try {
    await init.started.promise;
    assert.equal(calls, 1);
  } finally {
    init.finish.resolve();
    rows.resolve(Uint8Array.from(await readFile(join(out, "rows.json"))).buffer);
  }
  await ready;
  assert.deepEqual(await hits, [{ row: { id: "second" } }]);
  assert.equal(calls, 1);
});

test("tables divide up the files that other plugins leave", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-shared-limit-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "rows.csv");
  const lines = Array.from({ length: 1000 }, (_, i) => `id${i},${(i * 7919) % 99991},a,x`);
  await writeFile(path, "id,title,kind,hidden\n" + lines.join("\n") + "\n");
  let left;
  const fixed = {
    ...scan(t, opts),
    async write({ out, limits }) {
      left = limits.maxFiles;
      for (let i = 0; i < 6; i++) await writeFile(join(out, i + ".json"), "[]");
    },
  };
  const config = {
    source: csv(path),
    outDir: join(root, "public"),
    destination: {
      host: workersAssets(),
      path: "data",
      manifest: "manifest.json",
      pin: { bundled: true },
      limits: { maxFiles: 10, maxReadBytes: 4096 },
    },
  };
  const rows = parquet(t, { suggest: prefix(t.title) });
  const alone = await build({ ...config, indexes: { rows } });
  assert.ok(alone.engines.parquet.allocation.suggest > 3);
  const { fileBudget, engines } = await build({ ...config, indexes: { rows, fixed } });
  assert.equal(left, 9);
  assert.ok(fileBudget.used <= 10);
  assert.ok(engines.parquet.allocation.suggest <= 3);
  assert.ok(fileBudget.constrained.suggest);
});

test("search texts are split by the language of the index, not of the page", () => {
  assert.equal(wordsOf("ja")("地図を表示"), "地図 を 表示");
  assert.equal(wordsOf("zh-TW")("每個月都"), "每個 月 都");
  // Quotes ask Pagefind for an exact match, so they stay at both ends.
  assert.match(wordsOf("ja")('"地図を表示"'), /^".+"$/);
  assert.equal(wordsOf("en")('"foo-bar baz"'), '"foo-bar baz"');
});
