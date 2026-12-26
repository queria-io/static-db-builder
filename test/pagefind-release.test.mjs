// CHROME=/absolute/path/to/chromium node --test test/pagefind-release.test.mjs
import { objectStorage } from "static-db-builder/host/object-storage";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeSource } from "static-db-builder/build";
import { build } from "static-db-builder/engine/parquet/internals";
import { csv } from "static-db-builder/source/csv";
import { table, text } from "static-db-builder";
import { exact, parquet } from "static-db-builder/engine/parquet/client";
import { pagefind } from "static-db-builder/engine/pagefind/client";

function declare(table, text, pagefind) {
  const t = table({ id: text(), title: text(), kind: text() });
  return {
    articles: pagefind(t, {
      fields: [t.title],
      filterBy: [t.kind],
      select: [t.id],
      language: "en",
    }),
  };
}
const destination = { host: objectStorage(), path: "articles", manifest: "index.json" };
async function config(t, version) {
  const outDir = await mkdtemp(join(tmpdir(), "sdb-pagefind-version-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  return {
    indexes: declare(table, text, pagefind),
    destination: { ...destination, pin: { version } },
    outDir,
    source: {
      async snapshot({ db }) {
        const relation = `(select * from (values ('a','Map map map','x'), ('${version}','Map','y'), ('c','Map','z')) as docs(id,title,kind))`;
        return {
          version,
          primary: "docs",
          tables: { docs: { relation, schema: await describeSource(db, relation) } },
        };
      },
    },
  };
}

test("a build searches Pagefind without a browser and compares it with the published index", async (t) => {
  const cfg = await config(t, "v1");
  const input = join(cfg.outDir, "cases.jsonl");
  await writeFile(input, ['["map","x"]', '["map","z"]', '["none"]'].join("\n"));
  const answers = [];
  const check = {
    reference: false,
    inputs: [input],
    async answer(db, [q, kind]) {
      const hits = await db.articles.search(q, kind ? { where: { kind } } : {});
      answers.push(hits.map((hit) => hit.row.id));
      return hits;
    },
  };
  await build({ ...cfg, check: { compare: check } });
  assert.deepEqual(answers, [["a"], ["c"], []]);
  const old = join(cfg.outDir, "old");
  await cp(join(cfg.outDir, "articles"), old, { recursive: true });
  const again = { ...cfg, check: { compare: { ...check, reference: old } } };
  // Reads through WebAssembly are counted the same way every time.
  for (let i = 0; i < 5; i++) await build(again);
  await assert.rejects(
    build({ ...cfg, check: { compare: { ...check, reference: old, answer: () => assert.fail("wrong answer") } } }),
    /wrong answer/,
  );
  // The build runs only the script it wrote itself, never one from the published index.
  const manifest = JSON.parse(await readFile(join(old, "index.json"), "utf8"));
  const { layout } = manifest.engines.pagefind.metadata.articles;
  await writeFile(join(old, "pagefind/articles/pagefind.js"), 'throw Error("executed")');
  await assert.rejects(build(again), /pagefind.js differs/);
  layout.script = "0".repeat(64);
  await writeFile(join(old, "index.json"), JSON.stringify(manifest));
  await assert.rejects(build(again), /another language, or another version of static-db-builder or Pagefind/);
});

test("checks open indexes of several languages in one process", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sdb languages-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const items = table({ id: text(), title: text() });
  await writeFile(join(root, "items.csv"), "id,title\na,happy people\nb,library books\nc,地図の本\n");
  await writeFile(join(root, "cases.jsonl"), '"地図"\n');
  const seen = [];
  const run = (first, reference) => {
    const search = (language) =>
      pagefind(items, { fields: [items.title], select: [items.id], language });
    return build({
      source: csv(join(root, "items.csv"), { snapshotDir: join(root, "snapshots") }),
      indexes: { first: search(first), english: search("en") },
      outDir: join(root, "public"),
      destination: {
        host: workersAssets(),
        path: "data",
        manifest: "manifest.json",
        pin: { bundled: true },
      },
      check: { compare: {
        reference,
        inputs: [join(root, "cases.jsonl")],
        async answer(db, q) {
          const ids = async (index, text) => (await index.search(text)).map((hit) => hit.row.id);
          seen.push(await ids(db.first, q));
          // Stems such as happi are found only with the rules for English.
          seen.push(await ids(db.english, "happy"), await ids(db.english, "library"));
          return seen.slice(-3);
        },
      } },
    });
  };
  await run("ja", false);
  assert.deepEqual(seen, [["c"], ["a"], ["b"]]);
  const old = join(root, "old");
  await cp(join(root, "public/data"), old, { recursive: true });
  await assert.rejects(run("th", old), /another language/);
});

test("read limits also apply to Pagefind searches next to Parquet searches", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sdb mixed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const items = table({ id: text(), title: text() });
  const path = (name) => join(root, name);
  const write = (n) =>
    writeFile(
      path("items.csv"),
      "id,title\n" +
        Array.from({ length: n }, (_, i) => `${i},${i ? "pear" : "apple"} ${i}`).join("\n"),
    );
  await writeFile(path("q.jsonl"), '"apple"\n');
  const declared = [
    parquet(items, { byId: exact(items.id) }),
    pagefind(items, { fields: [items.title], select: [items.id], language: "en" }),
  ];
  const run = (reference, { limits, maxGrowth } = {}) =>
    build({
      source: csv(path("items.csv"), { snapshotDir: path("snapshots") }),
      indexes: { items: declared },
      table: "items",
      destination: {
        host: workersAssets(),
        path: "data",
        manifest: "m.json",
        pin: { bundled: true },
        limits,
      },
      outDir: path("out"),
      check: { compare: {
        reference,
        inputs: [path("q.jsonl")],
        maxGrowth,
        answer: (db, q) => db.items.search(q),
      } },
    });
  const published = async () => ({
    manifest: JSON.parse(await readFile(path("old/m.json"), "utf8")),
    read: async (name) => {
      const body = await readFile(path(name.replace(/^data/, "old"))).catch(() => null);
      return body && new Uint8Array(body).buffer;
    },
  });
  await write(3);
  await assert.rejects(run(false, { limits: { maxReadBytes: 9000 } }), /query byte budget/);
  await run(false);
  await cp(path("out/data"), path("old"), { recursive: true });
  await write(32);
  await run(published, { maxGrowth: 5 });
  await assert.rejects(run(published, { maxGrowth: 0 }), /budget/);
  await assert.rejects(run(false, { limits: { maxFiles: 5 } }), /file count budget: \d+/);
});

test(
  "Pagefind reads both index and projection from the pinned publication after current changes",
  { skip: !process.env.CHROME },
  async (t) => {
    const { chromium } = await import("playwright-core");
    const { build: bundle } = await import("esbuild");
    const files = new Map();
    async function publish(version) {
      const built = await build(await config(t, version));
      await built.publish(async (path, bytes) => files.set(path, Buffer.from(bytes)));
      return JSON.parse(files.get("current.json")).versions[0].revision;
    }
    const old = await publish("old");
    const entry = await bundle({
      stdin: {
        contents: `
 import { createClient } from "static-db-builder/client";
 import { table, text } from "static-db-builder";
 import {pagefind} from "static-db-builder/engine/pagefind/client";
 const indexes=(${declare})(table,text,pagefind);
 export const open=()=>createClient({indexes,destination:{...${JSON.stringify(destination)},pin:{current:true}}},{baseURL:location.href,files:async path=>(await fetch(path)).arrayBuffer()});
 `,
        resolveDir: process.cwd(),
      },
      platform: "browser",
      format: "esm",
      bundle: true,
      write: false,
    });
    files.set("entry.js", Buffer.from(entry.outputFiles[0].contents));
    const browser = await chromium.launch({ executablePath: process.env.CHROME });
    t.after(() => browser.close());
    const tab = await browser.newPage();
    const paths = [];
    await tab.route("**/*", async (route) => {
      const path = new URL(route.request().url()).pathname.slice(1);
      if (!path) return route.fulfill({ body: "<title>Local</title>", contentType: "text/html" });
      paths.push(path);
      if (!files.has(path)) return route.fulfill({ status: 404 });
      return route.fulfill({
        body: files.get(path),
        contentType: path.endsWith(".js") ? "application/javascript" : "application/octet-stream",
      });
    });
    await tab.goto("http://localhost:8080/");
    await tab.evaluate(async () => {
      window.oldClient = await (await import("./entry.js")).open();
      const field = document.createElement("input");
      document.body.append(field);
      window.oldClient.articles.attach(field);
      window.field = field;
    });
    assert.equal(
      paths.some((path) => path.includes("/pagefind/")),
      false,
    );
    const next = await publish("new");
    assert.notEqual(old, next);
    const initialized = tab.waitForRequest((req) => req.url().includes("pagefind-entry.json"));
    await tab.focus("input");
    await initialized;
    await tab.evaluate(() => {
      window.field.blur();
      window.field.focus();
    });
    await tab.evaluate(() => window.oldClient.articles.search.warmup());
    assert.equal(paths.filter((path) => path.endsWith("/rows.json")).length, 1);
    const result = await tab.evaluate(async () => {
      const current = await (await import("./entry.js")).open();
      const ids = [];
      for (const db of [window.oldClient, current]) {
        // First client joins the focus warmup; the second searches without a UI.
        for (const kind of ["x", "y", "z", "none"]) {
          const hits = await db.articles.search("map", { limit: 1, where: { kind } });
          ids.push(hits.map((hit) => hit.row.id));
        }
      }
      return ids;
    });
    assert.deepEqual(result, [["a"], ["old"], ["c"], [], ["a"], ["new"], ["c"], []]);
    assert.equal(paths.filter((path) => path === "current.json").length, 2);
    for (const revision of [old, next]) {
      for (const file of ["pagefind.js", "rows.json"])
        assert.equal(
          paths.filter((p) => p === "builds/" + revision + "/articles/pagefind/articles/" + file)
            .length,
          1,
        );
    }
  },
);

test(
  "pagefind() from the config searches in the browser next to exact() on one table",
  { skip: !process.env.CHROME },
  async (t) => {
    const { chromium } = await import("playwright-core");
    const { build: bundle } = await import("esbuild");
    const root = fileURLToPath(new URL("..", import.meta.url));
    const cwd = await mkdtemp(join(tmpdir(), "sdb-pagefind-config-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await mkdir(join(cwd, "node_modules"));
    await symlink(root, join(cwd, "node_modules/static-db-builder"));
    await writeFile(join(cwd, "package.json"), '{"type":"module"}');
    await writeFile(
      join(cwd, "posts.csv"),
      "slug,title,body,kind\nmap,地図,日本の地図を表示する,geo\nbook,本,図書館の本を検索する,book\n",
    );
    await writeFile(
      join(cwd, "sdb.config.ts"),
      `import { csv } from "static-db-builder/source/csv";
       import { exact } from "static-db-builder/engine/parquet";
       import { pagefind } from "static-db-builder/engine/pagefind";
       export default { source: csv("./posts.csv"), indexes: { posts: {
         bySlug: exact("slug"),
         search: pagefind({ fields: ["title", "body"], select: ["slug", "title"],
           filterBy: ["kind"], language: "ja" }),
       } }, check: { async expect(db) {
         const slugs = async (q) => (await db.posts.search(q)).map((hit) => hit.row.slug).join();
         return (await slugs("地図を表示")) === "map" && (await slugs("図書館の地図")) === "";
       } } };`,
    );
    const cli = spawnSync(process.execPath, [join(root, "dist/cli/main.js"), "build"], {
      cwd,
      encoding: "utf8",
    });
    assert.equal(cli.status, 0, cli.stderr);
    const entry = await bundle({
      stdin: {
        contents: `import { createClient } from "static-db-builder/client";
          import { search } from "./src/sdb.generated.ts";
          export const open = (options) => createClient(search, options);`,
        resolveDir: cwd,
      },
      platform: "browser",
      format: "esm",
      bundle: true,
      write: false,
    });
    const browser = await chromium.launch({ executablePath: process.env.CHROME });
    t.after(() => browser.close());
    const tab = await browser.newPage();
    let html = "<title>Local</title>";
    await tab.route("**/*", async (route) => {
      const path = new URL(route.request().url()).pathname.slice(1);
      if (!path) return route.fulfill({ body: html, contentType: "text/html" });
      const body =
        path === "entry.js"
          ? Buffer.from(entry.outputFiles[0].contents)
          : await readFile(join(cwd, "public", path)).catch(() => null);
      if (!body) return route.fulfill({ status: 404 });
      const contentType = path.endsWith(".js")
        ? "application/javascript"
        : "application/octet-stream";
      const headers = { "access-control-allow-origin": "*" };
      return route.fulfill({ body, contentType, headers });
    });
    await tab.goto("http://localhost:8080/");
    const result = await tab.evaluate(async () => {
      const db = await (await import("./entry.js")).open();
      const hits = await db.posts.search("地図");
      const none = await db.posts.search("地図", { where: { kind: "book" } });
      const [post] = await db.posts.bySlug(hits[0].row.slug);
      return { hits, none, body: post.body };
    });
    assert.deepEqual(result, {
      hits: [{ row: { slug: "map", title: "地図" } }],
      none: [],
      body: "日本の地図を表示する",
    });
    // The page language must not change the answers that check.expect saw in Node.js.
    for (const lang of ["", ' lang="en"', ' lang="ja"']) {
      html = `<html${lang}><title>Local</title>`;
      await tab.goto("http://localhost:8080/");
      const found = await tab.evaluate(async () => {
        const db = await (await import("./entry.js")).open();
        const queries = ["地図を表示", "図書館の地図"];
        return Promise.all(queries.map(async (q) => (await db.posts.search(q)).length));
      });
      assert.deepEqual(found, [1, 0], html);
    }
    // Code of another site runs only when baseURL names it.
    const other = await tab.evaluate(async () => {
      const { open } = await import("./entry.js");
      const search = async (options) => {
        try {
          return (await (await open(options)).posts.search("地図")).length;
        } catch (error) {
          return error.code;
        }
      };
      const from = "//other.test/";
      return [await search({ from }), await search({ from, baseURL: "http://other.test/" })];
    });
    assert.deepEqual(other, ["SDB_INVALID_ARGUMENT", 1]);
  },
);
