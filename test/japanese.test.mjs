import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as bundle } from "esbuild";
import { createClient } from "static-db-builder/client";
import { japanese } from "static-db-builder/engine/pagefind/japanese";
import { callOf } from "../dist/core/plugin.js";

const root = fileURLToPath(new URL("..", import.meta.url));

test("japanese() adds spellings of the same word", async () => {
  const spell = async (settings, text) => (await japanese(settings).prepare()).spellings(text);
  assert.deepEqual(await spell({}, "取り扱い"), ["取扱い", "とりあつかい"]);
  assert.ok((await spell({}, "絞り込み")).includes("絞込み"));
  assert.deepEqual(await spell({}, "サーバー"), ["さーばー"]);
  assert.deepEqual(await spell({ readings: false }, "サーバーの更新"), ["さーばー"]);
  assert.deepEqual(await spell({}, "plain text"), []);
});

test("aliases work in one direction and do not match a part of another word", async () => {
  const language = japanese({ aliases: { SDB: ["静的ＤＢ", "エスディービー"] } });
  const { spellings } = await language.prepare();
  assert.deepEqual(spellings("sdbの使い方").slice(-3), [
    "静的db",
    "エスディービー",
    "えすでぃーびー",
  ]);
  assert.deepEqual(spellings("sdbx, xsdb"), []);
  assert.ok(spellings("sdbx sdb").includes("静的db"));
  assert.ok(!spellings("静的db").includes("sdb"));
  const names = await japanese({
    aliases: { 京都: ["kyoto"], アプリ: ["app"], 食べログ: ["たべろぐ"] },
  }).prepare();
  for (const [text, name, found] of [
    ["東京都の人口", "kyoto", false],
    ["東京都と京都府の人口", "kyoto", true],
    ["アプリケーション", "app", false],
    ["新しいアプリを公開", "app", true],
    ["店を食べログで探す", "たべろぐ", true],
  ])
    assert.equal(names.spellings(text).includes(name), found, text);
  for (const aliases of [{ SDB: "静的DB" }, { SDB: [] }, { SDB: [" "] }, { "": ["a"] }])
    assert.throws(() => japanese({ aliases }), /write aliases as/);
});

test("the benchmark shows japanese() as the call to copy", () => {
  const language = japanese({ readings: false });
  assert.deepEqual(callOf("m", "pagefind", { fields: ["title"], language }), {
    module: "m",
    name: "pagefind",
    text: 'pagefind({ fields: ["title"], language: japanese({ readings: false }) })',
    uses: [{ module: "static-db-builder/engine/pagefind/japanese", name: "japanese" }],
  });
});

async function project(t, language) {
  const cwd = await mkdtemp(join(tmpdir(), "sdb japanese-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "node_modules"));
  await symlink(root, join(cwd, "node_modules/static-db-builder"));
  const write = (name, body) => writeFile(join(cwd, name), body);
  await write("package.json", '{"type":"module"}');
  await write(
    "items.csv",
    "id,body\na,商品の取り扱いについて\nb,ＡＰＩキーの更新\nc,アプリの公開\nd,サーバーの設定\n",
  );
  const configure = (language) =>
    write(
      "sdb.config.ts",
      `import { csv } from "static-db-builder/source/csv";
       import { pagefind } from "static-db-builder/engine/pagefind";
       import { japanese } from "static-db-builder/engine/pagefind/japanese";
       export default { source: csv("./items.csv"), indexes: { items: {
         search: pagefind({ fields: ["body"], select: ["id", "body"], language: ${language} }) } } };`,
    );
  await configure(language);
  const run = (...args) =>
    spawnSync(process.execPath, [join(root, "dist/cli/main.js"), ...args], { cwd, encoding: "utf8" });
  const path = join(cwd, "src/sdb.generated.ts");
  let n = 0;
  async function open() {
    const { search } = await import(pathToFileURL(path).href + "?" + n++);
    return createClient(search, {
      files: async (name) => {
        const body = await readFile(join(cwd, "public", name)).catch(() => null);
        return body && new Uint8Array(body).buffer;
      },
    });
  }
  return { cwd, configure, run, open, write, path };
}

test("Pagefind finds other spellings, and the app gets no dictionary", async (t) => {
  const { cwd, configure, run, open, path } = await project(t, "japanese()");
  const built = run("build");
  assert.equal(built.status, 0, built.stderr);
  const db = await open();
  const ids = async (q) => (await db.items.search(q)).map((hit) => hit.row.id);
  for (const [q, expected] of [
    ["取扱い", ["a"]],
    ["とりあつかい", ["a"]],
    ["こうしん", ["b"]],
    ["apiキー", ["b"]],
    ["ＡＰＩ", ["b"]],
    ["さーばー", ["d"]],
    // The search text keeps its kanji, so another word with the same reading is not found.
    ["行進", []],
  ])
    assert.deepEqual(await ids(q), expected, q);
  await db.items.search.preload("ＡＰＩ");
  // Rows come back as they were stored.
  assert.equal((await db.items.search("api"))[0].row.body, "ＡＰＩキーの更新");

  const { metafile } = await bundle({
    stdin: {
      contents: `import { createClient, httpFiles } from "static-db-builder/client";
        import { search } from "./src/sdb.generated.ts";
        export const open = () => createClient(search, { files: httpFiles("/") });`,
      resolveDir: cwd,
    },
    absWorkingDir: cwd,
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    metafile: true,
  });
  const inputs = Object.keys(metafile.inputs);
  assert.ok(inputs.some((name) => name.endsWith("dist/plugins/engine/pagefind/client.js")));
  assert.deepEqual(
    inputs.filter((name) => /node_modules\/kuromojin|pagefind\/japanese\.js/.test(name)),
    [],
  );
  // The client for Parquet shares its entry, but an app that only uses Pagefind must not get it.
  const [{ inputs: used }] = Object.values(metafile.outputs);
  assert.deepEqual(
    Object.keys(used).filter(
      (name) =>
        used[name].bytesInOutput && /plugins\/engine\/parquet|node_modules\/(hyparquet|fzstd)/.test(name),
    ),
    [],
  );

  await configure("japanese({ readings: false })");
  assert.equal(run("build").status, 0);
  const plain = await open();
  assert.deepEqual(await plain.items.search("こうしん"), []);
  assert.equal((await plain.items.search("取扱い")).length, 1);
});

test("a build stops when the search rules changed until --update accepts them", async (t) => {
  const { cwd, run, path, write } = await project(t, "japanese()");
  assert.equal(run("build").status, 0);
  const code = await readFile(path, "utf8");
  assert.match(code, /^\/\/ sdb: .*"rules":\{"japanese":1\}/m);
  const manifest = join(cwd, "public/sdb/manifest.json");
  const before = await readFile(manifest, "utf8");
  const old = code.replace('"japanese":1', '"japanese":0');
  await write("src/sdb.generated.ts", old);
  const stopped = run("build");
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr, /rules of japanese changed from version 0 to 1.*--update/);
  assert.equal(await readFile(manifest, "utf8"), before);
  assert.equal(await readFile(path, "utf8"), old);
  assert.equal(run("build", "--update").status, 0);
  assert.equal(await readFile(path, "utf8"), code);
});

test("the app refuses an index built with another normalization", async (t) => {
  const { run, open, configure, path, write } = await project(t, '"ja"');
  assert.equal(run("build").status, 0);
  const app = await readFile(path, "utf8");
  assert.doesNotMatch(app, /normalize|japanese/);
  await configure("japanese()");
  assert.equal(run("build").status, 0);
  await write("src/sdb.generated.ts", app);
  await assert.rejects(open(), /incompatible engine declaration/);
  await configure("{}");
  assert.match(run("build").stderr, /language must be a tag such as "ja", or japanese\(\)/);
});
