import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { DuckDBInstance } from "@duckdb/node-api";
import { createClient } from "static-db-builder/client";
import { readFrom } from "../dist/core/client.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const cli = join(root, "dist/cli/main.js");

async function project(t, config, files = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "sdb project-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "node_modules"));
  await symlink(root, join(cwd, "node_modules/static-db-builder"));
  await writeFile(join(cwd, "package.json"), '{"type":"module"}');
  const write = async (name, body) => {
    await mkdir(dirname(join(cwd, name)), { recursive: true });
    await writeFile(join(cwd, name), body);
  };
  await write("sdb.config.ts", config);
  for (const [name, body] of Object.entries(files)) await write(name, body);
  const run = (...args) => {
    // Terminals can color bare numbers in console.log. The messages must read the same there.
    // CI builds also compare the written rows with the source, so check that on every machine.
    const env = { ...process.env, FORCE_COLOR: "1", CI: "true", SDB_CI_REPRODUCE: "1" };
    delete env.NO_COLOR;
    const r = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8", env });
    return { ok: r.status === 0, out: r.stdout, err: r.stderr };
  };
  const built = (...args) => {
    const r = run("build", ...args);
    assert.ok(r.ok, r.err);
    return r.out;
  };
  const generated = (path = "src/sdb.generated.ts") => readFile(join(cwd, path), "utf8");
  let n = 0;
  async function open({ path = "src/sdb.generated.ts", outDir = "public", ...rest } = {}) {
    const { search } = await import(pathToFileURL(join(cwd, path)).href + "?" + n++);
    const files = async (name) => {
      const body = await readFile(join(cwd, outDir, name)).catch(() => null);
      return body && new Uint8Array(body).buffer;
    };
    return createClient(search, { files, ...rest });
  }
  return { cwd, write, run, built, generated, open };
}

const config = (extra = "", options = "") => `
import { csv } from "static-db-builder/source/csv";
import { exact, prefix, contains } from "static-db-builder/engine/parquet";
import { local } from "static-db-builder/host/local";
export default {
  source: csv("./items.csv"${options}),
  indexes: { items: {
    byId: exact("id"),
    suggest: prefix("title"),
    search: contains("title", { filterBy: "category" }),
  } },
  ${extra}
};`;
const items = `id,title,category,price,code,big,rate,version,day,sold,note
1,防水スピーカー,音響,1200,000042,9007199254740993,1.5,1.10,2026-01-02,true,
2,防水ケース,小物,800,000043,12,2,1.2,2026-01-03,false,
3,木製スピーカー,音響,5000,000044,13,0.25,1.3,2026-01-04,true,
`;

test("the first build runs a config that imports Rows before the file exists", async (t) => {
  const typed = config()
    .replace(
      "import { csv }",
      'import type { Rows } from "./src/sdb.generated.ts";\nimport { defineConfig } from "static-db-builder/config";\nimport { csv }',
    )
    .replace("export default {", "export default defineConfig<Rows>({")
    .replace(/};\s*$/, "});");
  const p = await project(t, typed, { "items.csv": items });
  p.built();
  p.built();
  assert.match(await p.generated(), /export type Rows/);
});

test("one config infers columns, writes typed client code and searches", async (t) => {
  const p = await project(t, config(), { "items.csv": items });
  const out = p.built();
  assert.match(out, /items\.code {2}text\(\) {2}warning: .*"000042"/);
  assert.match(out, /items\.big {2}text\(\) {2}warning: /);
  assert.match(out, /items\.version {2}text\(\) {2}warning: .*"1.10"/);
  assert.match(out, /items\.note .*no values/);
  const code = await p.generated();
  assert.match(code, /^\/\/ @generated/);
  for (const line of [
    "id: integer(),",
    "price: integer(),",
    "code: text(),",
    "rate: real(),",
    "day: date(),",
    "sold: boolean(),",
    "note: nullable(text()),",
  ])
    assert.ok(code.includes(line), line);
  assert.doesNotMatch(code, /items\.csv|static-db-builder\/(build|config|source)/);
  const db = await p.open();
  const [row] = await db.items.byId(1);
  assert.equal(row.code, "000042");
  assert.equal(row.rate, 1.5);
  assert.equal(row.day.toISOString(), "2026-01-02T00:00:00.000Z");
  assert.deepEqual((await db.items.suggest("防水")).map((r) => r.id).sort(), [1, 2]);
  const ids = async (...args) => (await db.items.search(...args)).map((r) => r.id).sort();
  assert.deepEqual(await ids("スピーカー"), [1, 3]);
  assert.deepEqual(await ids("防水", { where: { category: "音響" } }), [1]);
  assert.deepEqual(await ids("防水", { where: { category: ["音響", "小物"] } }), [1, 2]);
  assert.deepEqual(await ids("防水", { where: { category: [] } }), []);
  await assert.rejects(ids("防水", { where: { title: "a" } }), /where accepts only category/);

  await p.write(
    "app.ts",
    `import { createClient } from "static-db-builder/client";
import { search, type Rows } from "./src/sdb.generated.ts";
const db = await createClient(search);
const row: Rows["items"] = (await db.items.byId(1))[0];
const price: number = row.price;
const note: string | null = row.note;
await db.items.search("ab", { where: { category: ["a", "b"] } });
// @ts-expect-error id is a number
await db.items.byId("1");
// @ts-expect-error unknown filter
await db.items.search("ab", { where: { title: "a" } });
console.log(price, note);
`,
  );
  const tsc = spawnSync(
    process.execPath,
    [
      join(root, "node_modules/typescript/bin/tsc"),
      ..."--noEmit --strict --skipLibCheck --allowImportingTsExtensions --target es2022 --module nodenext app.ts".split(
        " ",
      ),
    ],
    { cwd: p.cwd, encoding: "utf8" },
  );
  assert.equal(tsc.status, 0, tsc.stdout);
});

test("data updates keep the generated types and incompatible data stops the build", async (t) => {
  const p = await project(t, config(), { "items.csv": items });
  p.built();
  const code = await p.generated();
  const manifest = () => readFile(join(p.cwd, "public/sdb/manifest.json"), "utf8");
  // Codes that now look numeric and rates that are now whole numbers keep their types.
  const narrow = items.replaceAll("0000", "").replace(",1.5,", ",3,").replace(",0.25,", ",4,");
  await p.write("items.csv", narrow);
  p.built();
  assert.equal(await p.generated(), code);
  const before = await manifest();
  for (const [name, body, error] of [
    ["type", items.replace(",800,", ",N/A,"), /items\.price: integer\(\) -> text\(\)/],
    ["null", items.replace("防水ケース", ""), /items\.title: text\(\) -> nullable\(text\(\)\)/],
    ["renamed", items.replace("price", "cost"), /items\.cost: new column\n.*items\.price: missing/],
  ]) {
    await p.write("items.csv", body);
    const r = p.run("build");
    assert.ok(!r.ok, name);
    assert.match(r.err, error);
    assert.match(r.err, /sdb build --update/);
    assert.equal(await manifest(), before);
    assert.equal(await p.generated(), code);
  }
  p.built("--update");
  assert.match(await p.generated(), /cost: integer\(\)/);
});

test("types in csv() override inference without --update", async (t) => {
  const p = await project(t, config(), { "items.csv": items });
  p.built();
  await p.write("sdb.config.ts", config("", `, { types: { code: "INTEGER", price: "VARCHAR" } }`));
  p.built();
  const code = await p.generated();
  assert.match(code, /code: integer\(\)/);
  assert.match(code, /price: text\(\)/);
});

test("select publishes only the named columns", async (t) => {
  const p = await project(t, config(`select: { items: ["id", "title", "category"] },`), {
    "items.csv": items,
  });
  p.built();
  assert.deepEqual(await (await p.open()).items.byId(2), [
    { id: 2, title: "防水ケース", category: "小物" },
  ]);
  // An unselected column may change freely.
  await p.write("items.csv", items.replace(",800,", ",N/A,"));
  p.built();
});

test("output locations are configurable and foreign files are never overwritten", async (t) => {
  const p = await project(
    t,
    config(`host: local("./site/idx"), output: "./packages/web/lib/search.ts",`),
    { "items.csv": items },
  );
  p.built();
  await stat(join(p.cwd, "site/idx/manifest.json"));
  const db = await p.open({ path: "packages/web/lib/search.ts", outDir: "site" });
  assert.equal((await db.items.byId(1)).length, 1);
  await p.write("packages/web/lib/search.ts", "export const mine = 1;\n");
  for (const args of [[], ["--update"]]) {
    const r = p.run("build", ...args);
    assert.ok(!r.ok);
    assert.match(r.err, /was not generated by sdb/);
  }
  assert.equal(await p.generated("packages/web/lib/search.ts"), "export const mine = 1;\n");
});

test("a build never replaces a folder that holds other files", async (t) => {
  const p = await project(t, config(`host: local("./public"),`), {
    "items.csv": items,
    "public/manifest.json": '{"name":"My app"}',
    "public/index.html": "mine",
  });
  assert.match(p.run("build").err, /public has 2 files, but sdb wrote none of them/);
  assert.equal(await readFile(join(p.cwd, "public/index.html"), "utf8"), "mine");
  await p.write("sdb.config.ts", config(`host: local("./public/my index"),`));
  assert.match(p.run("build").err, /Rename the folder "my index"/);
  // The folder on this machine stays out of the app.
  await p.write("sdb.config.ts", config(`host: local("./public/search"),`));
  p.built();
  await p.write("public/search/.DS_Store", "");
  p.built();
  assert.doesNotMatch(await p.generated(), /\.\/public|directory/);
  await p.write("public/search/notes/mine.txt", "mine");
  assert.match(p.run("build").err, /search has \d+ files, but sdb wrote \d+ of them/);
  assert.equal(await readFile(join(p.cwd, "public/search/notes/mine.txt"), "utf8"), "mine");
  await rm(join(p.cwd, "public/search/notes"), { recursive: true });
  // An index under another manifest name is still an index.
  await p.write("sdb.config.ts", config(`host: local("./public/search"), manifest: "meta.json",`));
  p.built();
  // The folder can be next to the copies of the source.
  await p.write("sdb.config.ts", config(`host: local("./search-index"),`));
  p.built();
  await p.write("sdb.config.ts", config(`host: local("./public/search"), manifest: "meta.json",`));
  p.built();
  assert.equal((await (await p.open()).items.byId(1)).length, 1);
});

test("rows too large for one read stop the build at once, and limits.maxReadBytes lets them through", async (t) => {
  // 30,000 rows of 160 bytes that do not compress, in 2 files: each file is far above 64 KiB.
  const rows = Array.from({ length: 30000 }, (_, i) =>
    [`k${i}`, randomBytes(80).toString("hex")].join(","),
  );
  const config = (limits) => `import { csv } from "static-db-builder/source/csv";
    import { exact } from "static-db-builder/engine/parquet";
    export default { source: csv("./items.csv"), indexes: { items: { byId: exact("id", { layout: { buckets: 2 } }) } }, ${limits} };`;
  const small = await project(t, config(""), { "items.csv": "id,note\n" + rows.join("\n") + "\n" });
  const started = Date.now();
  const stopped = small.run("build");
  assert.equal(stopped.ok, false);
  assert.match(stopped.err, /lookup byte budget: .*Increase buckets \(now 2\) or raise limits\.maxReadBytes in sdb\.config\.ts/);
  // Measuring each of the 15,000 keys of a file by writing it would take minutes.
  assert.ok(Date.now() - started < 60_000);
  const large = await project(t, config("limits: { maxReadBytes: 4_000_000 }"), {
    "items.csv": "id,note\n" + rows.join("\n") + "\n",
  });
  large.built();
  const db = await large.open();
  assert.equal((await db.items.byId("k29999"))[0].id, "k29999");
  const wrong = await project(t, config("limits: { maxReadBytes: 0 }"), { "items.csv": "id,note\nk1,a\n" });
  assert.match(wrong.run("build").err, /limits\.maxReadBytes must be a positive integer/);
});

test("config mistakes name the setting and the available columns", async (t) => {
  const p = await project(t, "", { "items.csv": items, q: "1\n" });
  assert.match(p.run("build").err, /must export the settings/);
  // Found before the source is read, which does not exist here.
  await p.write("sdb.config.ts", config(`host: "r2",`).replace("./items.csv", "./missing.csv"));
  assert.match(p.run("build").err, /Invalid host\. Use a host plugin, such as objectStorage\(\)/);
  await p.write("sdb.config.ts", "export default { index: {} };");
  assert.match(p.run("build").err, /needs indexes .*Found: index/);
  const attempt = async (index, extra = "") => {
    await p.write(
      "sdb.config.ts",
      `import { csv } from "static-db-builder/source/csv";
       import * as p from "static-db-builder/engine/parquet";
       export default { source: csv("./items.csv"), indexes: { items: { x: ${index} } }, ${extra} };`,
    );
    const r = p.run("build");
    assert.ok(!r.ok);
    return r.err;
  };
  assert.match(
    await attempt(`p.exact("idd")`),
    /indexes\.items\.x: unknown column idd\. Found: id,/,
  );
  assert.match(await attempt(`p.prefix("price")`), /price is integer, expected text/);
  assert.match(
    await attempt(`p.contains("title", { tokenize: "word" })`),
    /unknown tokenize word\. Found: bigram, trigram/,
  );
  for (const [access, error] of [
    ["termsPerQuery: 0", /indexes\.items\.x: access\.termsPerQuery must be a positive integer/],
    ["unfilteredDf: 5", /indexes\.items\.x: access\.unfilteredDf requires filterBy/],
  ])
    assert.match(await attempt(`p.inverted("title", { access: { ${access} } })`), error);
  for (const [search, error] of [
    [`p.exact("id", { layout: { bucket: 2 } })`, /items\.x\.layout: unknown setting bucket\. Use one of: buckets, zstdLevel/],
    [`p.exact("id", { layout: { buckets: 0 } })`, /items\.x\.layout\.buckets must be an integer/],
    [`p.exact("id", { layout: { fileList: "paged" } })`, /unknown setting fileList/],
    [`p.prefix("title", { layout: { fileList: "split" } })`, /layout\.fileList must be "whole" or "paged"/],
    [`p.all({ layout: { zstdLevel: 23 } })`, /layout\.zstdLevel must be an integer from 1 to 22/],
    [`p.contains("title", { select: ["title"] })`, /items\.x: select cannot have title, the column to search/],
    [`p.contains("title", { select: ["id", "id"] })`, /items\.x: select has the same column twice/],
    [`p.contains("title", { position: "at" })`, /items\.x: position requires select/],
    [`p.contains("title", { select: ["id"], position: "id" })`, /position must be a name that select does not have: id/],
    [`p.contains("title", { select: [] })`, /items\.x: select needs at least one column/],
    [`p.contains("title", { select: ["idd"] })`, /items\.x: unknown column idd/],
    [`p.contains("title", { select: ["id"], filterBy: "title" })`, /items\.x: filterBy cannot be used with select/],
    [`p.contains("title", { select: ["id"], layout: { dictionary: {} } })`, /layout\.dictionary cannot be used with select/],
    [`p.inverted("title", { layout: { buckets: 2 } })`, /unknown setting buckets\. Use one of: dictionary, postings/],
  ])
    assert.match(await attempt(search), error);
  assert.match(
    await attempt(`p.contains("title", { normalize: ["kana"] })`),
    /indexes\.items\.x: unknown normalize step kana\. Found: nfkc, lowercase/,
  );
  assert.match(
    await attempt(`{ type: "exact", column: "id" }`),
    /indexes\.items\.x: unknown search/,
  );
  assert.match(
    await attempt(`p.exact("id")`, `outdir: "dist"`),
    /Unknown setting outdir. Use one of: .*output/,
  );
  assert.match(
    await attempt(`p.exact("id")`, `limits: { maxReadByte: 1 }`),
    /limits: unknown setting maxReadByte\. Use one of: maxReadBytes, buildMemoryBytes/,
  );
  assert.match(await attempt(`p.exact("id")`, `schema: "main"`), /Set the schema in the source, such as fdl/);
  // Nothing but the message: frames inside SDB would lead readers to the wrong file.
  assert.equal((await attempt(`p.exact("idd")`)).trim().split("\n").length, 1);
  const thrown = await attempt(
    `p.exact("id")`,
    `check: { compare: { reference: false, inputs: ["q"], answer() { throw Error("mine") } } }`,
  );
  assert.match(thrown, /^Error: mine\n +at .*sdb\.config\.ts:\d+/);
  assert.doesNotMatch(thrown, /dist\//);
  assert.match(await attempt(`p.sql()`), /indexes\.items\.x: put sql\(\) in queries/);
  assert.match(
    await attempt(`p.exact("id")`, `queries: { items: p.sql() }`),
    /Both would be db\.items/,
  );
  assert.match(await attempt(`p.exact("id")`, `select: { other: ["id"] }`), /unknown table other/);
  for (const [indexes, error] of [
    ["{ items: {} }", /Declare a search for items/],
  ]) {
    await p.write(
      "sdb.config.ts",
      `import { csv } from "static-db-builder/source/csv";
       import * as p from "static-db-builder/engine/parquet";
       export default { source: csv("./items.csv"), indexes: ${indexes} };`,
    );
    assert.match(p.run("build").err, error);
  }
});

test("column names may use Japanese letters", async (t) => {
  const p = await project(
    t,
    `import { csv } from "static-db-builder/source/csv";
import { exact, prefix, contains } from "static-db-builder/engine/parquet";
     export default { source: csv("./items.csv"), indexes: { items: {
       byId: exact("番号"), suggest: prefix("商品名"), search: contains("商品名", { filterBy: "分類" }) } } };`,
    { "items.csv": "番号,商品名,分類\n1,地図帳,本\n2,地図,紙\n" },
  );
  p.built();
  const code = await p.generated();
  p.built();
  assert.equal(await p.generated(), code);
  const db = await p.open();
  assert.deepEqual(await db.items.byId(1), [{ 番号: 1, 商品名: "地図帳", 分類: "本" }]);
  assert.equal((await db.items.suggest("地図")).length, 2);
  assert.deepEqual(
    (await db.items.search("地図", { where: { 分類: "紙" } })).map((r) => r.番号),
    [2],
  );
});

test("several catalog tables share search names, term matches and all rows", async (t) => {
  const p = await project(
    t,
    `import { exact, inverted, all } from "static-db-builder/engine/parquet";
     import { plugin } from "./source.js";
     export default { source: plugin, indexes: {
       companies: { byId: exact("id", { order: ["name"] }),
         byText: inverted("name", { filterBy: "city", document: "id", access: { termsPerQuery: 4, unfilteredDf: 3 } }) },
       cities: { byId: exact("id"), all: all({ order: ["length(id)", "id desc"] }) },
     } };`,
    {
      "source.js": `import { csv } from "static-db-builder/source/csv";
        export const plugin = csv({ companies: "./companies.csv", cities: "./cities.csv" });`,
      "companies.csv":
        "id,name,city\nx1,東京工業,a\nx1,旧東京,a\nx2,東京商事,b\nx3,東京,b\nx4,大阪商事,b\n",
      "cities.csv": "id,label\na,A\nb,B\ncc,C\n",
    },
  );
  p.built();
  const reads = [];
  const db = await p.open({ onRead: (path) => reads.push(path) });
  assert.deepEqual(
    (await db.companies.byId("x1")).map((r) => r.name),
    ["旧東京", "東京工業"].sort(),
  );
  assert.deepEqual(await db.cities.byId("a"), [{ id: "a", label: "A" }]);
  assert.deepEqual(
    (await db.cities.all()).map((r) => r.id),
    ["b", "a", "cc"],
  );
  const { terms, matches } = db.companies.byText;
  const names = (hits) => hits.map((hit) => hit.row.name).sort();
  const found = await terms("東京商事");
  assert.deepEqual(found.map(({ text, df }) => [text, df]).sort(), [
    ["京商", 1],
    ["商事", 2],
    ["東京", 3],
  ]);
  assert.ok(reads.at(-1).includes("byText/nfkc_lowercase/terms"));
  const rare = found.filter((term) => term.df < 3);
  assert.deepEqual(names(await matches(rare)), ["大阪商事", "東京商事"].sort());
  const local = await matches(found, { where: { city: ["a"] } });
  assert.deepEqual(names(local), ["旧東京", "東京工業"].sort());
  assert.deepEqual(local[0].terms, [found.find((term) => term.text === "東京")]);
  assert.deepEqual(await terms("無関係"), []);
  assert.deepEqual(await matches([]), []);
  assert.deepEqual(await matches(found, { where: { city: [] } }), []);
  await assert.rejects(matches(found, { where: { id: "x1" } }), /where accepts only city/);
  // Parallel searches read a shared file once.
  reads.length = 0;
  await Promise.all([db.companies.byText.terms("大阪商事"), db.companies.byText.terms("大阪商事")]);
  assert.equal(reads.length, new Set(reads).size);
});

test("check replays queries against the generated declaration", async (t) => {
  const body = config(`check: { compare: { reference: false, inputs: [new URL("./q.jsonl", import.meta.url)],
    answer: (db, q) => db.items.byId(q.id) } },`);
  const p = await project(t, body, { "items.csv": items, "q.jsonl": '{"id":1}\n{"id":2}\n' });
  const early = p.run("check");
  assert.match(early.err, /Run sdb build first/);
  p.built();
  const r = p.run("check");
  assert.ok(r.ok, r.err);
});

test("text searches without filterBy, blank filter values and larger data", async (t) => {
  const rows = Array.from(
    { length: 30000 },
    (_, i) => `${i},防水木製スピーカー ${(i * 7919) % 99991}型,${i % 50 ? "c" + (i % 5) : '" "'}`,
  );
  const p = await project(
    t,
    `import { csv } from "static-db-builder/source/csv";
import { contains, inverted } from "static-db-builder/engine/parquet";
     export default { source: csv("./items.csv"), indexes: { items: {
       a: contains("title"), b: inverted("title"),
       c: contains("title", { filterBy: "category" }) } } };`,
    { "items.csv": "id,title,category\n" + rows.join("\n") },
  );
  p.built();
  const db = await p.open();
  assert.equal((await db.items.a("スピーカー")).length, 30000);
  assert.equal((await db.items.b.matches(await db.items.b.terms("スピーカー"))).length, 30000);
  assert.equal((await db.items.c("スピーカー")).length, 30000);
  assert.equal((await db.items.c("スピーカー", { where: { category: " " } })).length, 600);
  assert.equal((await db.items.c("スピーカー", { where: { category: "" } })).length, 0);
});

test("R2 projects publish a current pointer and can be checked", async (t) => {
  const p = await project(
    t,
    'import { objectStorage } from "static-db-builder/host/object-storage";' +
      config(`host: objectStorage(), check: { compare: { reference: false,
      inputs: [new URL("./q.jsonl", import.meta.url)], answer: (db, q) => db.items.byId(q.id) } },`),
    {
      "items.csv": items,
      "q.jsonl": '{"id":1}\n',
      "publish.mjs": `import { buildProject } from "static-db-builder/build";
        import { createClient } from "static-db-builder/client";
        import config from "./sdb.config.ts";
        const store = new Map();
        const built = await buildProject(config);
        await built.publish(async (key, data) => store.set(key, data));
        const { search } = await import("./src/sdb.generated.ts");
        const files = async (path) => {
          const data = store.get(path);
          return data ? new Uint8Array(data).buffer : null;
        };
        const db = await createClient(search, { files });
        console.log("found " + (await db.items.byId(1)).length);`,
    },
  );
  p.built();
  const r = p.run("check");
  assert.ok(r.ok, r.err);
  const published = spawnSync(process.execPath, ["publish.mjs"], { cwd: p.cwd, encoding: "utf8" });
  assert.match(published.stdout, /found 1/, published.stderr);
});

test("a generated file that cannot be written leaves the index unchanged", async (t) => {
  const p = await project(t, config(), { "items.csv": items });
  p.built();
  const manifest = () => readFile(join(p.cwd, "public/sdb/manifest.json"), "utf8");
  const before = await manifest();
  await p.write("items.csv", items.replace("price", "cost"));
  await mkdir(join(p.cwd, "src/sdb.generated.ts.tmp"));
  assert.ok(!p.run("build", "--update").ok);
  assert.equal(await manifest(), before);
});

test("a client reads from a base path and reports missing files as null", async () => {
  const seen = [];
  const { files } = readFrom("https://x.test/app", async (url) => {
    seen.push(url);
    return new Response("a", {
      status: url.endsWith("none") ? 404 : url.endsWith("bad") ? 500 : 200,
    });
  });
  assert.equal((await files("data/a")).byteLength, 1);
  assert.equal(await files("none"), null);
  await assert.rejects(files("bad"), /500 bad/);
  assert.equal(seen[0], "https://x.test/app/data/a");
});

test("a catalog keeps its own column types and rejects unsupported ones clearly", async (t) => {
  const p = await project(
    t,
    `import { exact } from "static-db-builder/engine/parquet";
     import { catalogSource } from "./node_modules/static-db-builder/dist/core/source.js";
     export default { source: catalogSource({ catalog: "data.db", version: "v1" }),
       indexes: { items: { byId: exact("id") } }, ...(process.env.PICK && { select: { items: ["id", "size"] } }) };`,
  );
  const instance = await DuckDBInstance.create(join(p.cwd, "data.db"));
  const db = await instance.connect();
  await db.run(
    "create table items as select 1::bigint as id, '01' as code, 2::double as size, 1.5::decimal(9,2) as fee",
  );
  db.closeSync();
  instance.closeSync();
  const r = p.run("build");
  assert.match(r.err, /Unsupported type DECIMAL\(9,2\) in items\.fee.*select/);
  process.env.PICK = "1";
  t.after(() => delete process.env.PICK);
  p.built();
  assert.match(await p.generated(), /id: bigint\(\),\n\s*size: real\(\)/);
});

test("where reads only the matching part of a frequent term", async (t) => {
  const rows = Array.from({ length: 40000 }, (_, i) => `${i},商品 ${(i * 7919) % 99991},c${i % 8}`);
  const p = await project(t, config(), { "items.csv": "id,title,category\n" + rows.join("\n") });
  const out = p.built();
  assert.doesNotMatch(out, /SDB audit/);
  let bytes = 0;
  const db = await p.open({ onRead: (_, n) => (bytes += n) });
  const measure = async (...args) => {
    bytes = 0;
    const { length } = await db.items.search(...args);
    return { length, bytes };
  };
  const every = await measure("商品");
  assert.equal(every.length, 40000);
  // Values share files by hash, so compare the average over all of them.
  let total = 0;
  for (let i = 0; i < 8; i++) {
    const some = await measure("商品", { where: { category: "c" + i } });
    assert.equal(some.length, 5000);
    total += some.bytes;
  }
  assert.ok(total / 8 < every.bytes / 2, JSON.stringify({ every, average: total / 8 }));
});

test("query filters, sorts and types rows", async (t) => {
  const p = await project(
    t,
    `import { csv } from "static-db-builder/source/csv";
import { exact, query } from "static-db-builder/engine/parquet";
export default { source: csv("./items.csv"),
indexes: { items: { byId: exact("id"), query: query() } } };`,
    { "items.csv": items },
  );
  p.built();
  assert.ok((await p.generated()).includes("query: query(columns.items),"));
  const reads = [];
  const db = await p.open({ onRead: (path) => reads.push(path) });
  const cheap = await db.items.query({
    where: { category: "音響", price: { lt: 5000 } },
    orderBy: { price: "asc" },
    select: ["id", "day"],
  });
  assert.deepEqual(cheap, [{ id: 1, day: new Date("2026-01-02") }]);
  assert.equal((await db.items.query()).length, 3);
  assert.equal(reads.filter((path) => !path.endsWith("manifest.json")).length, 1);
});

test("sql() adds db.sql, and other projects do not import the SQL engine", async (t) => {
  const source = (withSql) => `import { csv } from "static-db-builder/source/csv";
import { all, exact, query, sql } from "static-db-builder/engine/parquet";
export default { source: csv({ items: "./items.csv", shops: "./shops.csv" }), ${withSql ? "queries: { sql: sql() }," : ""}
  indexes: { items: { byId: exact("id"), query: query() }, shops: { all: all() } },
  check: { compare: { reference: false, inputs: ["inputs.jsonl"], answer: (db, q) => ${withSql ? "db.sql`select id from items where category = ${q}`" : "db.items.query({ where: { category: q } })"} } } };`;
  const p = await project(t, source(true), {
    "items.csv": items,
    "shops.csv": "id,category\n1,音響\n2,小物\n",
    "inputs.jsonl": '"音響"\n',
  });
  p.built();
  const db = await p.open();
  const max = 5000;
  assert.deepEqual(
    await db.sql`select s.id, count(*) as n from items i join shops s on i.category = s.category
      where i.price < ${max} group by s.id order by s.id`,
    [
      { id: 1, n: 1 },
      { id: 2, n: 1 },
    ],
  );
  const checked = p.run("check");
  assert.ok(checked.ok, checked.err);
  await p.write("sdb.config.ts", source(false));
  p.built();
  assert.ok(!(await p.generated()).includes("parquet/sql"));
  assert.equal((await p.open()).sql, undefined);
  await p.write(
    "sdb.config.ts",
    config("queries: { sql: sql() }").replace("prefix,", "prefix, sql,"),
  );
  const failed = p.run("build");
  assert.ok(!failed.ok);
  assert.match(failed.err, /queries\.sql: sql\(\) needs a table with query\(\) or all\(\)/);
});

test("normalize finds other spellings and keeps the stored text", async (t) => {
  const titles = [
    "防水スピーカー",
    "ＪＢＬ ｽﾋﾟｰｶｰ",
    "jbl ケース",
    "①番 ㈱山田",
    "が ぎ",
    "ﾀﾞﾝﾎﾞｰﾙ",
    "",
  ];
  const steps = ["nfkc", "lowercase"];
  const source = (normalize) => `import { csv } from "static-db-builder/source/csv";
import { contains, inverted, query } from "static-db-builder/engine/parquet";
export default { source: csv("./items.csv"), indexes: { items: {
  search: contains("title", { normalize: ${JSON.stringify(normalize)}, filterBy: "category" }),
  ranked: inverted("title", { normalize: ${JSON.stringify(normalize)}, tokenize: "trigram" }),
  query: query() } } };`;
  const p = await project(t, source(steps), {
    "items.csv":
      "id,title,category\n" +
      titles.map((v, i) => `${i},${v},${i % 2 ? "a" : "b"}`).join("\n") +
      "\n",
  });
  p.built();
  const db = await p.open();
  const spell = (v) => v.normalize("NFKC").toLowerCase();
  for (const text of [
    "ｽﾋﾟｰｶｰ",
    "スピーカー",
    "jbl",
    "ＪＢＬ",
    "1番",
    "(株)",
    "ダン",
    "が ぎ",
    "zz",
  ]) {
    const expected = titles.filter((v) => spell(v).includes(spell(text)));
    assert.equal(expected.length > 0, text !== "zz");
    const found = (await db.items.search(text)).map((row) => row.title);
    assert.deepEqual(found, expected, text);
    const rows = await db.items.query({ where: { title: { contains: text, normalize: steps } } });
    assert.deepEqual(
      rows.map((row) => row.title),
      expected,
      text,
    );
  }
  assert.deepEqual(
    (await db.items.search("JBL", { where: { category: "a" } })).map((row) => row.title),
    ["ＪＢＬ ｽﾋﾟｰｶｰ"],
  );
  const terms = await db.items.ranked.terms("JBLｽﾋﾟｰｶｰ");
  assert.deepEqual(
    terms.map((term) => term.text).sort(),
    ["jbl", "スピー", "ピーカ", "ーカー"].sort(),
  );
  const [best] = await db.items.ranked.matches(terms);
  assert.equal(best.row.title, "ＪＢＬ ｽﾋﾟｰｶｰ");
  assert.equal((await db.items.query({ where: { title: { contains: "ｽﾋﾟｰｶｰ" } } })).length, 2);
  assert.equal((await db.items.query({ where: { title: { contains: "ｽﾋﾟｰｶｰ", normalize: [] } } })).length, 1);

  // Generated code must not read an index built with other steps.
  await p.write("src/old.ts", await p.generated());
  await p.write("sdb.config.ts", source(["nfkc"]));
  p.built();
  await assert.rejects(p.open({ path: "src/old.ts" }), /incompatible index/);
  assert.deepEqual(
    (await (await p.open()).items.search("jbl")).map((row) => row.title),
    ["jbl ケース"],
  );
});

test("a plugin with its own file format works from the config beside Parquet", async (t) => {
  const p = await project(
    t,
    `import { csv } from "static-db-builder/source/csv";
     import { exact } from "static-db-builder/engine/parquet";
     import { lines } from "./lines-plugin.js";
     export default { source: csv({ items: "./items.csv", shops: "./shops.csv" }), indexes: {
       items: { byId: exact("id") }, shops: { has: lines("name", { loud: true }) } },
       check: { compare: { reference: false, inputs: ["q.jsonl"], answer: (db, q) => db.shops.has(q) } } };`,
    {
      "items.csv": items,
      "shops.csv": "id,name\n1,east\n2,west\n",
      "q.jsonl": '"EAST"\n',
      "lines-plugin.js": `import { lines as client } from "./lines-client.js";
        import { writeFile } from "node:fs/promises";
        const plugin = {
          name: "lines",
          validate({ queries }) { if (Object.keys(queries).length) throw Error("no queries"); },
          async compile({ tables, reference, use }) {
            const indexes = {}, code = { indexes: {} };
            const lines = use("../lines-client.js", "lines"), logicalOf = use("static-db-builder/plugin", "logicalOf");
            for (const [name, { schema, searches }] of Object.entries(tables)) {
              const [[id, { column, loud }]] = Object.entries(searches);
              if (!schema[column]) throw Error("unknown column " + column);
              indexes[name] = { ...client(id, loud), logical: schema, async write({ db, rows, out }) {
                const result = await db.runAndReadAll("select " + column + " from " + rows);
                await writeFile(out + "/values.txt", result.getRows().flat().join("\\n"));
              } };
              code.indexes[name] = "{ ..." + lines + "(" + JSON.stringify(id) + ", " + loud + "), logical: " + logicalOf + "(" + reference(name) + ") }";
            }
            return { indexes, code };
          },
        };
        export const lines = (column, options) => ({ plugin, column, ...options });`,
      "lines-client.js": `import { separate } from "static-db-builder/plugin";
        export const lines = (id, loud) => ({
          engine: separate("lines"), contract: { id, loud },
          bind: ({ files }) => ({
            async [id](text) {
              const all = new TextDecoder().decode(await files("values.txt")).split("\\n");
              return all.includes(loud ? text.toLowerCase() : text);
            },
          }),
        });`,
    },
  );
  p.built();
  assert.match(await p.generated(), /from "\.\.\/lines-client\.js"/);
  const db = await p.open();
  assert.equal(await db.shops.has("WEST"), true);
  assert.equal(await db.shops.has("north"), false);
  assert.equal((await db.items.byId(1)).length, 1);
  const checked = p.run("check");
  assert.ok(checked.ok, checked.err);
});

test("the build core loads Parquet code only when a plugin asks for it", async (t) => {
  const p = await project(
    t,
    `import { csv } from "static-db-builder/source/csv";
     import { count } from "./count-plugin.js";
     export default { source: csv("./items.csv"), indexes: { items: { total: count() } } };`,
    {
      "items.csv": items,
      "count-client.js": `import { separate } from "static-db-builder/plugin";
        export const count = (logical) => ({ engine: separate("count"), logical,
          bind: ({ files }) => ({ total: async () =>
            Number(new TextDecoder().decode(await files("count.txt"))) }) });`,
      "count-plugin.js": `import { writeFile } from "node:fs/promises";
        import { count as client } from "./count-client.js";
        const compile = async ({ tables, reference, use }) => {
          const [[name, { schema }]] = Object.entries(tables);
          return {
            indexes: { [name]: { ...client(schema), async write({ db, rows, out }) {
              const result = await db.runAndReadAll("select count(*) from " + rows);
              await writeFile(out + "/count.txt", String(result.value(0, 0)));
            } } },
            code: {
              indexes: { [name]: use("../count-client.js", "count") + "(" +
                use("static-db-builder/plugin", "logicalOf") + "(" + reference(name) + "))" },
            },
          };
        };
        const plugin = { name: "count", compile };
        export const count = () => ({ plugin });`,
      // Fails as soon as anything loads the Parquet library.
      "guard.mjs": `import { registerHooks } from "node:module";
        registerHooks({ resolve(specifier, context, next) {
          if (/hyparquet|fzstd|parquet-build|parquet-client|planner\\/write/.test(specifier))
            throw Error("loaded " + specifier + " from " + context.parentURL);
          return next(specifier, context);
        } });`,
      "run.mjs": `import "./guard.mjs";
        const { buildProject } = await import("./node_modules/static-db-builder/dist/core/project.js");
        const { workersAssets } = await import("static-db-builder/host/workers-assets");
        const { default: config } = await import("./sdb.config.ts");
        await buildProject({ ...config, host: workersAssets() });`,
    },
  );
  const r = spawnSync(process.execPath, ["run.mjs"], { cwd: p.cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(await (await p.open()).items.total(), 3);
});

test("contains, inverted and prefix ignore case and width unless the config says otherwise", async (t) => {
  const source = (rows) => rows.map(([id, title]) => `${id},${title}\n`).join("");
  const p = await project(
    t,
    `import { csv } from "static-db-builder/source/csv";
     import { contains, exact, inverted, prefix, query } from "static-db-builder/engine/parquet";
     export default { source: csv("./items.csv"), indexes: { items: {
       byTitle: exact("title"),
       suggest: prefix("title", { order: ["id"] }), suggestAsIs: prefix("title", { normalize: [] }),
       search: contains("title"), searchAsIs: contains("title", { normalize: [] }),
       similar: inverted("title"), query: query(),
     } } };`,
    {
      "items.csv":
        "id,title\n" +
        source([[1, "Water Bottle"], [2, "ＷＡＴＥＲ filter"], [3, "water"], [4, "Wax"], [5, "Hot water"]]),
    },
  );
  p.built();
  const { items } = await p.open();
  const ids = (rows) => rows.map((row) => row.id);
  // Sorted by the converted text, then by the order of the config.
  assert.deepEqual(ids(await items.suggest("Water")), [3, 1, 2]);
  assert.deepEqual(await items.suggest("ＷＡＴＥＲ", { limit: 1 }), [{ id: 3, title: "water" }]);
  assert.deepEqual(await items.suggest(""), []);
  assert.deepEqual(ids(await items.suggestAsIs("Water")), [1]);
  assert.deepEqual(ids(await items.search("WATER")).sort(), [1, 2, 3, 5]);
  assert.deepEqual(ids(await items.searchAsIs("water")).sort(), [3, 5]);
  assert.deepEqual((await items.similar.terms("WA")).map((term) => term.text), ["wa"]);
  assert.deepEqual(ids(await items.query({ where: { title: { startsWith: "WATER" } } })), [1, 2, 3]);
  assert.deepEqual(ids(await items.byTitle("Water")), []);

  await p.write("items.csv", "id,title\n1,a\n2,\n");
  assert.match(p.run("build", "--update").err, /null prefix key items\.suggest\.title/);
});

test("contains with select finds the same rows as a plain substring, without the text in the index", async (t) => {
  const titles = [
    "aaaa", "abab", "ababab", "ABAB", "a", "", "ａｂａ", "x\u{20BB7}野家", "\u{20BB7}野", "野家x\u{20BB7}",
    "ab ba", "banana", "ananas", "東京都", "京都東", "東京都京都", "é", "e\u0301e", "bab", "㈱東京",
  ];
  const wide = Array.from({ length: 400 }, (_, i) => `common ${i % 7} words ${i}`);
  const all = [...titles, ...wide];
  const p = await project(
    t,
    `import { json } from "./json.mjs";
     import { contains } from "static-db-builder/engine/parquet";
     const select = ["id"];
     export default { source: json, indexes: { items: {
       plain: contains("title", { normalize: [], select }),
       named: contains("title", { select: ["id", "sdb_text"] }),
       placed: contains("title", { normalize: [], select, position: "at" }),
       longest: contains("title", { normalize: [], select, order: ["length(title) desc", "id"] }),
       folded: contains("title", { select: ["id", "price"], order: ["id desc"] }),
       three: contains("title", { normalize: [], select, tokenize: "trigram" }),
       whole: contains("title", { order: ["id desc"] }),
     } } };`,
    {
      "items.jsonl": all.map((title, id) => JSON.stringify({ id, title, price: id % 3 })).join("\n"),
      "json.mjs": `import { views } from "static-db-builder/source/views";
        import { csv } from "static-db-builder/source/csv";
        export const json = views(csv({ none: "./none.csv" }), {
          items: "select id::integer as id, title, price::integer as price, 7 as sdb_text, 100 - id::integer as sdb_id from read_json('items.jsonl')",
        });`,
      "none.csv": "a\n1\n",
    },
  );
  p.built();
  const { items } = await p.open();
  const ids = (rows) => rows.map((row) => row.id);
  const sorted = (rows) => ids(rows).sort((a, b) => a - b);
  const texts = ["aa", "aaa", "aaaa", "ab", "aba", "abab", "babab", "ana", "anan", "東京都", "京都", "\u{20BB7}野", "x\u{20BB7}野", "common 3", "words 39", "zz", "mon 3 wo"];
  for (const text of texts) {
    const expected = all.flatMap((title, id) => (title.includes(text) ? [id] : []));
    assert.deepEqual(sorted(await items.plain(text)), expected, text);
    const places = expected.map((id) => [id, Array.from(all[id].split(text)[0]).length]);
    assert.deepEqual((await items.placed(text)).map(({ id, at }) => [id, at]), places, text);
    if (Array.from(text).length > 2) assert.deepEqual(sorted(await items.three(text)), expected, text);
  }
  for (const text of ["ＡＢＡ", "(株)", "東京", "COMMON 1"])
    assert.deepEqual(ids(await items.folded(text)), ids(await items.whole(text)), text);
  // Only the selected columns come back, in the order of the config.
  assert.deepEqual(await items.folded("ABAB", { limit: 2 }), [{ id: 3, price: 0 }, { id: 2, price: 2 }]);
  assert.deepEqual(await items.named("x\u{20BB7}"), [{ id: 7, sdb_text: 7 }, { id: 9, sdb_text: 7 }]);
  // The order can use columns that are not returned.
  assert.deepEqual(ids(await items.longest("ab", { limit: 3 })), [2, 10, 1]);
  await assert.rejects(items.plain("a"), /at least 2 characters/);
  await assert.rejects(items.plain("ab", { where: { id: 1 } }), /where/);
});

test("contains with select gives a term in many rows its own file", async (t) => {
  const titles = Array.from({ length: 3000 }, (_, i) => `ab${i % 3 ? "" : " ab"} ${(i * 7919) % 3000}`);
  const p = await project(
    t,
    `import { csv } from "static-db-builder/source/csv";
     import { contains } from "static-db-builder/engine/parquet";
     export default { source: csv("./items.csv"), limits: { maxReadBytes: 4096 }, indexes: { items: {
       search: contains("title", { select: ["id"], position: "at" }) } } };`,
    { "items.csv": "id,title\n" + titles.map((title, id) => `${id},${title}\n`).join("") },
  );
  p.built();
  const manifest = JSON.parse(await readFile(join(p.cwd, "public/sdb/manifest.json"), "utf8"));
  const [large] = Object.values(manifest.engines.parquet.metadata.large);
  assert.ok("ab" in large);
  const { items } = await p.open();
  for (const text of ["ab", "ab ab", "b 12", "2999"]) {
    const expected = titles.flatMap((title, id) => (title.includes(text) ? [[id, title.indexOf(text)]] : []));
    assert.deepEqual((await items.search(text)).map(({ id, at }) => [Number(id), at]), expected, text);
  }
});

test("changing a result never changes a later search, and normalize ignores source column names", async (t) => {
  const p = await project(
    t,
    `import { csv } from "static-db-builder/source/csv";
     import { all, exact, prefix, contains, query, sql } from "static-db-builder/engine/parquet";
     import { pagefind } from "static-db-builder/engine/pagefind";
     export default { source: csv("./items.csv"), queries: { sql: sql() }, indexes: { items: {
       words: pagefind({ fields: ["title"], select: ["title"], language: "en" }), byId: exact("id"), byTitle: prefix("title"), all: all(), query: query(),
       search: contains("title", { normalize: ["lowercase"] }) } } };`,
    { "items.csv": "id,title,__sdb_text,day\n1,ABC map,zzz,2026-01-02\n2,other,yyy,2026-01-03\n" },
  );
  p.built();
  const db = await p.open();
  const searches = {
    byId: () => db.items.byId(1),
    byTitle: () => db.items.byTitle("ABC"),
    all: () => db.items.all(),
    query: () => db.items.query({ where: { id: 1 } }),
    search: () => db.items.search("abc"),
    sql: () => db.sql`select * from items where id = 1`,
    words: async () => (await db.items.words("abc")).map((hit) => hit.row),
  };
  for (const [name, search] of Object.entries(searches)) {
    const [row] = await search();
    const before = structuredClone(row);
    assert.equal(before.title, "ABC map", name);
    row.title = "changed";
    row.day?.setFullYear(1999);
    assert.deepEqual({ ...(await search())[0] }, before, name);
  }
});

test("one table mixes plugins, and generated names never clash", async (t) => {
  const word = (name) => `import { writeFile } from "node:fs/promises";
    import { exact as client } from "./${name}-client.js";
    const plugin = { name: "${name}", async compile({ tables, reference, use }) {
      const indexes = {}, code = {};
      for (const [table, { schema, searches }] of Object.entries(tables)) {
        const [[id, { column }]] = Object.entries(searches);
        indexes[table] = { ...client(schema, id), async write({ db, rows, out }) {
          const result = await db.runAndReadAll("select " + column + " from " + rows);
          await writeFile(out + "/values.txt", result.getRows().flat().join("\\n"));
        } };
        // Every name below is also used by the generated file or by the Parquet plugin.
        code[table] = use("../${name}-client.js", "exact") + "(" +
          use("../${name}-client.js", "columns") + "(" + reference(table) + "), " + JSON.stringify(id) + ")";
      }
      return { indexes, code: { indexes: code } };
    } };
    export const ${name} = (column) => ({ plugin, column });`;
  const reader = (name) => `import { separate, logicalOf } from "static-db-builder/plugin";
    export const columns = logicalOf;
    export const exact = (logical, id) => ({ engine: separate("${name}"), logical, contract: { id },
      bind: ({ files, range }) => ({ [id]: async (text) => {
        const found = new TextDecoder().decode(await files("values.txt")).split("\\n").includes(text);
        const start = range && new TextDecoder().decode(await range("values.txt", 0, 3));
        return { plugin: "${name}", found, start };
      } }) });`;
  const config = (searches) => `import { csv } from "static-db-builder/source/csv";
    import { exact } from "static-db-builder/engine/parquet";
    import { first } from "./first-plugin.js";
    import { second } from "./second-plugin.js";
    export default { source: csv("./items.csv"), indexes: { items: { ${searches} } } };`;
  const p = await project(
    t,
    config(`a: first("title"), byId: exact("id"), b: second("category")`),
    {
      "items.csv": items,
      "first-plugin.js": word("first"),
      "first-client.js": reader("first"),
      "second-plugin.js": word("second"),
      "second-client.js": reader("second"),
    },
  );
  p.built();
  const code = await p.generated();
  assert.match(code, /exact as exact2/);
  assert.match(code, /exact as exact3/);
  const { items: db } = await p.open();
  assert.deepEqual(Object.keys(db).sort(), ["a", "b", "byId"]);
  assert.equal((await db.byId(1))[0].title, "防水スピーカー");
  assert.deepEqual(await db.a("防水ケース"), { plugin: "first", found: true, start: undefined });
  assert.equal((await db.b("小物")).found, true);
  // Each engine reads only its own files, and every read is measured.
  const { search } = await import(pathToFileURL(join(p.cwd, "src/sdb.generated.ts")).href);
  const { revision } = JSON.parse(await readFile(join(p.cwd, "public/sdb/manifest.json"), "utf8"));
  const reads = [];
  const load = async (path) => {
    const body = await readFile(join(p.cwd, "public", path)).catch(() => null);
    return body && new Uint8Array(body).buffer;
  };
  const partial = await createClient(search, {
    files: load,
    range: async (path, offset, length) => (await load(path)).slice(offset, offset + length),
    onRead: (path, bytes) => reads.push([path, bytes]),
  });
  reads.length = 0;
  assert.equal((await partial.items.a("防水ケース")).start, "防");
  assert.deepEqual(reads.at(-1), [`sdb/${revision.slice(0, 16)}/first/items/values.txt`, 3]);
  assert.ok(reads.every(([path]) => path.startsWith(`sdb/${revision.slice(0, 16)}/first/`)));

  const manifest = JSON.parse(await readFile(join(p.cwd, "public/sdb/manifest.json"), "utf8"));
  assert.deepEqual(Object.keys(manifest.engines).sort(), ["first", "parquet", "second"]);
  manifest.engines.first.format = 2;
  await assert.rejects(createClient(search, { files: load, manifest }), /first files use format 2/);
  // The same config generates the same code.
  p.built();
  assert.equal(await p.generated(), code);
});

test("check.expect reads both Pagefind and exact in Node without a query file", async (t) => {
  const p = await project(
    t,
    `
    import { csv } from "static-db-builder/source/csv";
    import { exact } from "static-db-builder/engine/parquet";
    import { pagefind } from "static-db-builder/engine/pagefind";
    import type { Database } from "./src/sdb.generated.js";
    import assert from "node:assert/strict";
    export default {
      source:csv("./articles.csv"),
      indexes:{ articles:{byId:exact("slug"), search:pagefind({fields:["title"],select:["slug"],language:"en"})}},
      check:{async expect(db: Database){
        const [hit]=await db.articles.search("coffee",{limit:1});
        assert.equal(hit.row.slug,"a");
        assert.equal((await db.articles.byId(hit.row.slug))[0].title,"coffee");
        if(false){
          // @ts-expect-error slug is text
          await db.articles.byId(1);
          // @ts-expect-error title is absent from the projection
          hit.row.title;
        }
      }}
    };`,
    { "articles.csv": "slug,title\na,coffee\nb,tea\n" },
  );
  p.built();
  const result = p.run("check");
  assert.ok(result.ok, result.err);
  const tsc = spawnSync(
    join(root, "node_modules/.bin/tsc"),
    [
      "--strict",
      "--skipLibCheck",
      "--target",
      "es2022",
      "--module",
      "nodenext",
      "--noEmit",
      "--typeRoots",
      join(root, "node_modules/@types"),
      "sdb.config.ts",
    ],
    { cwd: p.cwd, encoding: "utf8" },
  );
  assert.equal(tsc.status, 0, tsc.stdout);
});

test("pagefind() and exact() share one table from the config", async (t) => {
  const config = (settings) => `import { csv } from "static-db-builder/source/csv";
    import { exact } from "static-db-builder/engine/parquet";
    import { pagefind } from "static-db-builder/engine/pagefind";
    export default { source: csv("./items.csv"), indexes: { items: {
      byId: exact("id"), search: pagefind(${settings}) } } };`;
  const settings = `{ fields: ["title"], select: ["title", "category"], filterBy: ["category"], language: "ja" }`;
  const p = await project(t, config(settings), { "items.csv": items });
  p.built();
  const db = await p.open();
  assert.equal((await db.items.byId(2))[0].category, "小物");
  assert.equal(typeof db.items.search, "function");
  assert.equal(typeof db.items.search.attach, "function");
  const { revision } = JSON.parse(await readFile(join(p.cwd, "public/sdb/manifest.json"), "utf8"));
  const rows = await readFile(join(p.cwd, "public/sdb", revision.slice(0, 16), "pagefind/items/search/rows.json"), "utf8");
  assert.deepEqual(JSON.parse(rows)[1], { title: "防水ケース", category: "小物" });
  await p.write(
    "app.ts",
    `import { createClient } from "static-db-builder/client";
import { search } from "./src/sdb.generated.ts";
const db = await createClient(search, { from: "/", baseURL: "/" });
const [hit] = await db.items.search("ab", { limit: 3, where: { category: "a" } });
const title: string = hit.row.title;
const price: number = (await db.items.byId(1))[0].price;
// @ts-expect-error not selected
hit.row.price;
// @ts-expect-error not a filter
await db.items.search("ab", { where: { title: "a" } });
console.log(title, price);
`,
  );
  const flags =
    "--noEmit --strict --skipLibCheck --allowImportingTsExtensions --target es2022 --module nodenext app.ts";
  const tsc = spawnSync(
    process.execPath,
    [join(root, "node_modules/typescript/bin/tsc"), ...flags.split(" ")],
    { cwd: p.cwd, encoding: "utf8" },
  );
  assert.equal(tsc.status, 0, tsc.stdout);
  // Searches of both plugins are checked in one answer, with nothing but the config.
  const checked = (count) =>
    config(settings).replace(
      "} } };",
      `} }, check: { compare: { reference: false, inputs: ["q.jsonl"], async answer(db, q) {
        const hits = await db.items.search(q, { where: { category: "音響" } });
        if (hits.length !== ${count}) throw Error("found " + hits.length);
        return [hits, await db.items.byId(1)];
      } } } };`,
    );
  await p.write("q.jsonl", '"スピーカー"\n');
  await p.write("sdb.config.ts", checked(2));
  p.built();
  const check = p.run("check");
  assert.ok(check.ok, check.err);
  await p.write("sdb.config.ts", checked(3));
  assert.match(p.run("build").err, /found 2/);
  await p.write("sdb.config.ts", config(settings.replace('["title"]', '["name"]')));
  assert.match(p.run("build").err, /indexes\.items\.search: unknown column name/);
  await p.write("sdb.config.ts", config(settings.replace('["title"]', '["price"]')));
  assert.match(p.run("build").err, /price must be text/);
});

test("a config can describe its own host", async (t) => {
  const host = (delivery, maxFiles) =>
    `host: { delivery: "${delivery}", maxFiles: ${maxFiles}, maxFile: 1e6, range: false }`;
  const p = await project(t, config(host("bundled", 20)), { "items.csv": items });
  p.built();
  assert.equal((await (await p.open()).items.byId(1)).length, 1);
  assert.match(await p.generated(), /"maxFiles":20.*"bundled":true/);
  // Data that changes without a deploy is found through current.json.
  await p.write("sdb.config.ts", config(host("versioned", null)));
  p.built();
  assert.match(await p.generated(), /"delivery":"versioned".*"current":"[0-9a-f]{16}"/);
  await p.write("sdb.config.ts", config(host("bundled", 2)));
  assert.match(p.run("build").err, /budget/);
});

test("check.expect stops the build before the switch and says what differed", async (t) => {
  const p = await project(t, "", { "items.csv": items, "q.jsonl": '"スピーカー"\n' });
  const write = (body, extra = "") =>
    p.write(
      "sdb.config.ts",
      `import assert from "node:assert/strict";
       import { defineConfig } from "static-db-builder/config";
       import { csv } from "static-db-builder/source/csv";
       import { exact, contains } from "static-db-builder/engine/parquet";
       import { pagefind } from "static-db-builder/engine/pagefind";
       export default defineConfig({ source: csv("./items.csv"), indexes: { items: {
         byId: exact("id"), search: contains("title"),
         words: pagefind({ fields: ["title"], select: ["title"], language: "ja" }),
       } }, check: { ${extra} ${body} } });`,
    );
  const passing = `async expect(db) {
    const hits = await db.items.search("スピーカー");
    assert.deepEqual(hits.map((hit) => hit.id), [1, 3]);
    assert.equal((await db.items.words("ケース"))[0].row.title, "防水ケース");
    assert.equal((await db.items.byId(2))[0].title, "防水ケース");
  }`;
  await write(passing);
  assert.match(p.built(), /SDB expectations passed/);
  const files = async () => [
    await readFile(join(p.cwd, "public/sdb/manifest.json"), "utf8"),
    await p.generated(),
  ];
  const before = await files();
  await p.write("items.csv", items.replace("木製スピーカー", "木製の机"));
  const failed = p.run("build");
  assert.ok(!failed.ok);
  assert.match(failed.err, /strictly deep-equal[^]*3[^]*at .*sdb\.config\.ts:\d+/);
  assert.doesNotMatch(failed.err, /dist\/|generatedMessage/);
  assert.deepEqual(await files(), before);
  const again = p.run("check");
  assert.ok(again.ok, again.err);
  assert.match(again.out, /SDB expectations passed/);

  // Both kinds of checks run when both are set.
  const compare = 'compare: { reference: false, inputs: ["q.jsonl"], answer: (db, q) => db.items.search(q) },';
  await write("compare: undefined, expect: () => {}");
  assert.match(p.built(), /SDB expectations passed/);
  await write("expect: () => {}", compare);
  assert.match(p.built(), /SDB search checked 1[^]*SDB expectations passed/);
  for (const [body, error] of [
    ["expect: async () => false", /check\.expect returned false/],
    ["expect: true", /check\.expect must be a function/],
    ["", /check needs expect\(db\), compare/],
    ["expected() {}", /check: unknown setting expected/],
    ['inputs: ["q.jsonl"], answer() {}', /check: unknown setting inputs\. Use one of: expect, compare/],
    ["compare: { answer() {} }", /missing search inputs/],
    ['compare: { input: ["q.jsonl"] }', /check\.compare: unknown setting input\./],
    ['compare: { inputs: ["q.jsonl"] }', /check\.compare\.inputs needs check\.compare\.answer/],
  ]) {
    await write(body);
    assert.match(p.run("build").err, error, body);
  }
});

test("rows with the same key keep the order of the source", async (t) => {
  const rows = Array.from(
    { length: 3000 },
    (_, i) => `${i},k${(i * 7919) % 5},same ${i % 3},${i % 2 ? "a" : "b"},${(i * 7) % 3}`,
  );
  // A source column can hide DuckDB's own rowid, in any case.
  for (const last of ["other", "rowid", "ROWID"]) {
    const p = await project(
      t,
      `import { csv } from "static-db-builder/source/csv";
       import { all, exact, contains, prefix, query } from "static-db-builder/engine/parquet";
       export default { source: csv("./items.csv"), indexes: { items: {
         byKey: exact("k"), start: prefix("k"), all: all(), query: query(),
         search: contains("title", { filterBy: "kind" }) } } };`,
      { "items.csv": `id,k,title,kind,${last}\n` + rows.join("\n") + "\n" },
    );
    p.built();
    const { items } = await p.open();
    const results = {
      byKey: [600, await items.byKey("k1")],
      start: [600, await items.start("k1")],
      all: [3000, await items.all()],
      query: [3000, await items.query()],
      search: [3000, await items.search("same")],
    };
    for (const [name, [count, found]] of Object.entries(results)) {
      const ids = found.map((row) => row.id);
      assert.equal(ids.length, count, name);
      assert.deepEqual(
        ids,
        ids.toSorted((a, b) => a - b),
        last + " " + name,
      );
      assert.deepEqual(Object.keys(found[0]).sort(), ["id", "k", "title", "kind", last].sort());
    }
  }
});

test("covers() builds from GeoJSON text and returns the areas that contain a point", async (t) => {
  const area = (w, s, e, n) =>
    JSON.stringify({
      type: "Polygon",
      coordinates: [
        [
          [w, s],
          [e, s],
          [e, n],
          [w, n],
          [w, s],
        ],
      ],
    });
  const csvRow = (id, part, geometry) => `${id},${part},"${geometry.replaceAll('"', '""')}"\n`;
  const rows =
    "id,part,geometry\n" +
    csvRow(1, "west", area(139, 35, 139.05, 35.1)) +
    csvRow(2, "east", area(139.05, 35, 139.1, 35.1)) +
    csvRow(3, "both", area(139.04, 35.04, 139.06, 35.06)) +
    csvRow(4, "date line", area(-180, 0, -179.9, 0.1)) +
    csvRow(5, "empty", '{"type":"Polygon","coordinates":[]}') +
    "6,none,\n";
  const covers = (options = "") => `
import { csv } from "static-db-builder/source/csv";
import { covers } from "static-db-builder/engine/parquet";
export default { source: csv("./areas.csv"), indexes: { areas: { at: covers("geometry"${options}) } } };`;
  const p = await project(t, covers(), { "areas.csv": rows });
  p.built();
  const db = await p.open();
  const at = async (latitude, longitude) =>
    (await db.areas.at({ latitude, longitude })).sort((a, b) => a.id - b.id);
  assert.deepEqual(await at(35.02, 139.02), [{ id: 1, part: "west" }]);
  assert.deepEqual(await at(35.05, 139.055), [
    { id: 2, part: "east" },
    { id: 3, part: "both" },
  ]);
  assert.deepEqual(await at(36, 139), []);
  assert.deepEqual(await at(0.05, 180), [{ id: 4, part: "date line" }]);
  await assert.rejects(at(91, 139), /latitude from -90 to 90/);
  await assert.rejects(at(NaN, 139), /latitude from -90 to 90/);

  // Code generated for another level must not read this data as empty.
  const code = await p.generated();
  await p.write("src/old.ts", code.replace(/covers\(([^()]*)\)/, "covers($1, { level: 14 })"));
  await assert.rejects(p.open({ path: "src/old.ts" }), /incompatible index/);

  await p.write("sdb.config.ts", covers(", { level: 14 }"));
  p.built();
  assert.match(await p.generated(), /covers\([^()]*, \{ level: 14 \}\)/);
  const coarse = await p.open();
  assert.equal((await coarse.areas.at({ latitude: 35.02, longitude: 139.02 }))[0].id, 1);

  await p.write("areas.csv", rows + csvRow(7, "point", '{"type":"Point","coordinates":[139,35]}'));
  const failed = p.run("build");
  assert.ok(!failed.ok);
  assert.match(failed.err, /covers\(\): expected a GeoJSON Polygon[^]*found Point[^]*Value: /);
});

test("stored tables are read in parallel in their own order, and views in one thread", async (t) => {
  const app = await project(
    t,
    `import { all } from "static-db-builder/engine/parquet";
     import { workersAssets } from "static-db-builder/host/workers-assets";
     import { catalogSource } from "./node_modules/static-db-builder/dist/core/source.js";
     export default { source: catalogSource({ catalog: "data.db", version: "v1" }),
       host: workersAssets(), indexes: { items: { all: all() }, viewed: { all: all() } } };`,
  );
  const instance = await DuckDBInstance.create(join(app.cwd, "data.db"));
  const db = await instance.connect();
  // More than one row group, so that several threads have work. Every row ties in the index order.
  await db.run(`create table items as select (hash(i) % 1000003)::integer as n
    from range(400000) t(i)`);
  await db.run("create view viewed as select current_setting('threads')::integer as threads");
  const wanted = (await db.runAndReadAll("select n from items order by rowid")).getRows().flat();
  db.closeSync();
  instance.closeSync();
  app.built("--update");
  const client = await app.open();
  assert.deepEqual(await client.viewed.all(), [{ threads: 1 }]);
  assert.deepEqual((await client.items.all()).map((row) => row.n), wanted);
});

test("the files of one build are never read with the manifest of another", async (t) => {
  const p = await project(t, config(), { "items.csv": items });
  p.built();
  const older = await p.open();
  const folder = async () =>
    JSON.parse(await readFile(join(p.cwd, "public/sdb/manifest.json"), "utf8")).revision.slice(0, 16);
  const before = await folder();
  await p.write("items.csv", items + "9,傘,小物,300,000049,14,1,1.4,2026-01-05,true,\n");
  p.built();
  assert.notEqual(await folder(), before);
  await assert.rejects(stat(join(p.cwd, "public/sdb", before)), /ENOENT/);
  assert.equal((await (await p.open()).items.byId(9))[0].title, "傘");
  // Clients can share what they read once, also across builds.
  const big = (first) =>
    "id,title\n" + Array.from({ length: 20000 }, (_, i) => `${i},t${String(first + i).padStart(6, "0")}\n`).join("");
  await p.write("sdb.config.ts", `import { csv } from "static-db-builder/source/csv";
    import { prefix } from "static-db-builder/engine/parquet";
    import { local } from "static-db-builder/host/local";
    export default { source: csv("./items.csv"), host: local(), indexes: { items: {
      find: prefix("title", { layout: { buckets: 64, fileList: "paged" } }) } } };`);
  const memory = new Map();
  for (const first of [0, 5000]) {
    await p.write("items.csv", big(first));
    p.built("--update");
    const db = await p.open({ memory, maxAge: 0 });
    const last = "t" + String(first + 19999).padStart(6, "0");
    assert.deepEqual((await db.items.find(last)).map((row) => row.title), [last]);
    assert.ok(memory.size);
  }

  // A client with the earlier manifest finds none of the new files under its paths.
  await assert.rejects(older.items.byId(1), /Missing index file/);
});

test("searches can have any names, whatever files other searches write", async (t) => {
  const p = await project(
    t,
    `import { csv } from "static-db-builder/source/csv";
     import { exact, prefix, contains } from "static-db-builder/engine/parquet";
     import { local } from "static-db-builder/host/local";
     export default {
       source: csv({ a: "./a.csv", a_b: "./b.csv" }),
       indexes: {
         a: {
           b_c: exact("id"),
           search: contains("title", { filterBy: "kind" }),
           search_terms: exact("id"),
           terms: prefix("title"),
           list: exact("title"),
           hot: contains("title"),
         },
         a_b: { c: exact("id") },
       },
       host: local(),
     };`,
    { "a.csv": "id,title,kind\n1,apple,a\n2,banana,b\n", "b.csv": "id,title\n1,cherry\n" },
  );
  p.built();
  const { a, a_b } = await p.open();
  const titles = (rows) => rows.map(({ title }) => title);
  assert.deepEqual(titles(await a.b_c(1)), ["apple"]);
  assert.deepEqual(titles(await a_b.c(1)), ["cherry"]);
  assert.deepEqual(titles(await a.search("ana")), ["banana"]);
  assert.deepEqual(titles(await a.search_terms(2)), ["banana"]);
  assert.deepEqual(titles(await a.terms("app")), ["apple"]);
  assert.deepEqual(titles(await a.list("apple")), ["apple"]);
  assert.deepEqual(titles(await a.hot("ana")), ["banana"]);
});

test("names that differ only in case are rejected on every system", async (t) => {
  const p = await project(
    t,
    config().replace("byId: exact", "Search: exact"),
    { "items.csv": items },
  );
  assert.match(p.run("build").err, /Rename search or Search in items\. They differ only in case/);
});

test("a column keeps its type when some rows have no value", async (t) => {
  const p = await project(
    t,
    `import { csv } from "static-db-builder/source/csv";
     import { exact } from "static-db-builder/engine/parquet";
     import { local } from "static-db-builder/host/local";
     export default { source: csv("./items.csv"), indexes: { items: { byId: exact("id") } }, host: local() };`,
    { "items.csv": "id,n,d,r,b,t,e\na,10,2026-01-01,1.5,true,001,\nb,,,,,,\nc,5,2026-01-02,2.5,false,2,\n" },
  );
  const out = p.built();
  for (const line of ["n  nullable(integer())", "d  nullable(date())", "r  nullable(real())", "b  nullable(boolean())"])
    assert.ok(out.includes(`items.${line}\n`), line + "\n" + out);
  assert.match(out, /items\.t {2}nullable\(text\(\)\) {2}warning: .*"001"/);
  assert.match(out, /items\.e .*no values/);
  const [row] = await (await p.open()).items.byId("b");
  assert.deepEqual([row.n, row.d, row.r, row.b], [null, null, null, null]);
});

test("columns can have the names that the build uses for itself", async (t) => {
  const names = ["a", "e", "s", "p", "item", "original", "wanted", "found", "shard", "filename"];
  const p = await project(t, config(), {
    "items.csv": ["id,title,category," + names, "x,One,t," + names.map((n) => n + 1), "y,Two,t," + names.map((n) => n + 2)].join("\n"),
  });
  p.built();
  const [row] = await (await p.open()).items.byId("y");
  assert.deepEqual(names.map((name) => row[name]), names.map((n) => n + 2));
});

test("a key with many rows gets its own file whatever its column is called", async (t) => {
  // Text that does not compress. The rows of k0 and k1 are over the size of one read.
  const body = Array.from({ length: 400 }, () => randomBytes(1500).toString("base64url"));
  const files = async (name) => {
    const p = await project(
      t,
      `import { csv } from "static-db-builder/source/csv";
       import { exact } from "static-db-builder/engine/parquet";
       import { local } from "static-db-builder/host/local";
       export default { source: csv("./items.csv"), indexes: { items: { byKey: exact("${name}") } }, host: local() };`,
      { "items.csv": [name + ",n,body", ...body.map((text, i) => `k${i < 300 ? i % 2 : i},${i},${text}`)].join("\n") },
    );
    p.built();
    const { items } = await p.open();
    assert.equal((await items.byKey("k1")).length, 150);
    assert.equal((await items.byKey("k399")).length, 1);
    const paths = await readdir(join(p.cwd, "public"), { recursive: true });
    return paths.filter((path) => path.endsWith(".parquet")).map((path) => path.split("/").at(-1)).sort();
  };
  const expected = await files("code");
  assert.deepEqual(await files("s"), expected);
  assert.deepEqual(await files("__bytes"), expected);
});

test("the generated file holds any field name of a struct", async (t) => {
  const p = await project(
    t,
    `import { parquet } from "static-db-builder/source/parquet";
     import { exact } from "static-db-builder/engine/parquet";
     import { local } from "static-db-builder/host/local";
     export default { source: parquet("./items.parquet"), indexes: { items: { byId: exact("id") } }, host: local() };`,
  );
  const field = "a\u2028b\u2029*/`";
  const instance = await DuckDBInstance.create();
  const db = await instance.connect();
  await db.run(
    `copy (select 1 id, {'${field}': 'x'} s) to '${join(p.cwd, "items.parquet")}' (format parquet)`,
  );
  db.closeSync();
  instance.closeSync();
  p.built();
  p.built();
  assert.equal((await (await p.open()).items.byId(1))[0].s[field], "x");
});

test("a wrong call of a search says what is wrong, with a code", async (t) => {
  const p = await project(
    t,
    `import { csv } from "static-db-builder/source/csv";
     import { all, contains, covers, exact, inverted, prefix, query } from "static-db-builder/engine/parquet";
     import { local } from "static-db-builder/host/local";
     export default { source: csv("./items.csv"), host: local(), indexes: { items: {
       byId: exact("id"), byTitle: exact("title"), suggest: prefix("title"), find: query(), every: all(),
       search: contains("title", { filterBy: "category" }), similar: inverted("title"), at: covers("area"),
     } } };`,
  );
  const area = JSON.stringify({ type: "Polygon", coordinates: [[[139, 35], [140, 35], [140, 36], [139, 35]]] });
  await writeFile(
    join(p.cwd, "items.csv"),
    `id,title,category,area\n1,speaker,audio,"${area.replaceAll('"', '""')}"\n`,
  );
  p.built();
  const { items } = await p.open();
  assert.equal((await items.byId(1)).length, 1);
  assert.equal((await items.byId.many([1, 2])).length, 1);
  assert.equal((await Promise.all([1, 2].map(items.byId))).flat().length, 1);
  assert.deepEqual(await items.byTitle(""), []);
  assert.equal((await items.search("speaker", { where: { category: "audio" } })).length, 1);
  assert.equal((await items.search("speaker", undefined)).length, 1);
  assert.equal((await items.search("speaker", { limit: 1, where: { category: "audio" } })).length, 1);
  assert.deepEqual(await items.search("speaker", { limit: 0 }), []);
  assert.equal((await Promise.all(["speaker"].map(items.suggest)))[0].length, 1);
  const wrong = [
    [() => items.byId("1"), /id expects an integer/],
    [() => items.byId(1.5), /id expects an integer/],
    [() => items.byId(), /id expects an integer/],
    [() => items.byId({ not: null }), /id expects an integer/],
    [() => items.byId.many(["1"]), /id expects an integer/],
    [() => items.byId.many("1"), /expects a list/],
    [() => items.byTitle(1), /title expects a string/],
    [() => items.byTitle(null), /title expects a string/],
    [() => items.suggest(1), /title expects a string/],
    [() => items.search(1), /title expects a string/],
    [() => items.search("speaker", { max: 1 }), /unknown search option max/],
    [() => items.search("no such text", { max: 1 }), /unknown search option max/],
    [() => items.search("speaker", { limit: -1 }), /limit must be 0 or more/],
    [() => items.search("no such text", { limit: "1" }), /limit must be 0 or more/],
    [() => items.search("speaker", { where: null }), /where must be an object/],
    [() => items.search("speaker", { where: { category: 1 } }), /where.category must be text/],
    [() => items.search("speaker", { where: { category: ["audio", 1] } }), /where.category must be text/],
    [() => items.similar.terms(1), /title expects a string/],
    [() => items.similar.matches(["sp"]), /expects terms/],
    [() => items.similar.matches([], { limit: 1 }), /unknown search option limit/],
    [() => items.at({ latitude: "35", longitude: 139 }), /as numbers/],
    [() => items.at(), /as numbers/],
    [() => items.suggest("speaker", { max: 1 }), /unknown search option max/],
    [() => items.suggest("speaker", { limit: 1.5 }), /limit must be 0 or more/],
    [() => items.byId(1, { limit: 1 }), /unknown search option limit/],
    [() => items.every({ limit: 1 }), /unknown search option limit/],
    [() => items.similar.matches([null]), /expects terms/],
    [() => items.find({ were: {} }), /unknown search option were. Use one of: where, orderBy/],
    [() => items.find(5), /must be an object/],
    [() => items.find(null), /must be an object/],
    [() => items.find({ where: "" }), /where must be an object/],
    [() => items.find({ where: false }), /where must be an object/],
    [() => items.find({ where: { OR: [false] } }), /where.OR must be an object/],
    [() => items.find({ orderBy: null }), /orderBy must be an object/],
    [() => items.find({ select: "id" }), /select must be an array/],
    [() => items.find({ where: { title: { contains: "a", normalize: ["x"] } } }), /unknown normalize step/],
    [() => items.find({ where: { id: "1" } }), /where.id must be integer/],
  ];
  for (const [call, message] of wrong)
    await assert.rejects(async () => call(), (error) => {
      assert.match(error.message, message);
      assert.equal(error.name, "SdbError");
      assert.equal(error.code, "SDB_INVALID_ARGUMENT", error.message);
      return true;
    });
});
