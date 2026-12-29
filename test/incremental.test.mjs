import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, symlink, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import { buildIncrementalContains } from "static-db-builder/incremental";

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "incremental-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "node_modules"));
  await symlink(
    fileURLToPath(new URL("..", import.meta.url)),
    join(root, "node_modules/static-db-builder"),
  );
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  t.after(() => {
    db.closeSync();
    instance.closeSync();
  });
  const snapshot = async (name, query) => {
    const path = join(root, name + ".parquet");
    await db.run(`COPY (${query}) TO '${path.replaceAll("'", "''")}' (FORMAT PARQUET)`);
    return path;
  };
  const directory = join(root, "index");
  const build = (base, current) =>
    buildIncrementalContains({ directory, base, current, key: "id", column: "name" });
  const output = join(directory, "search.ts");
  let n = 0;
  const open = async () => {
    const { openSearch } = await import(pathToFileURL(output).href + "?" + n++);
    return openSearch("https://example.test/");
  };
  const fetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = fetch;
  });
  globalThis.fetch = async (url) => {
    const data = await readFile(join(directory, "public", new URL(url).pathname));
    return new Response(data);
  };
  return { snapshot, build, open, directory, output };
}

const initial =
  "select * from (values ('01','old label',1),('02','gone label',2),('03','same label',3)) t(id,name,n)";
test("a cumulative overlay replaces and hides old matches even if the new text misses", async (t) => {
  const { snapshot, build, open, directory, output } = await setup(t);
  const base = await snapshot("base", initial);
  const current = await snapshot(
    "edit",
    "select * from (values ('01','new title',1),('03','same label',NULL),('04','added label',4)) t(id,name,n)",
  );
  await build(base, base);
  const old = await open();
  const result = await build(base, current);
  assert.deepEqual([result.added, result.updated, result.deleted], [1, 2, 1]);
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "--strict",
      "--noEmit",
      "--skipLibCheck",
      "--allowImportingTsExtensions",
      "--module",
      "nodenext",
      "--target",
      "es2022",
      output,
    ],
    { stdio: "inherit" },
  );
  const find = await open();
  assert.deepEqual(await find("old"), []);
  assert.deepEqual(await find("gone"), []);
  assert.deepEqual(await find("title"), [{ id: "01", name: "new title", n: 1 }]);
  assert.deepEqual(
    (await find("label")).sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: "03", name: "same label", n: null },
      { id: "04", name: "added label", n: 4 },
    ],
  );
  assert.equal((await old("label")).length, 3);
  assert.equal((await build(base, current)).bytes, 0);
  assert.equal((await readdir(join(directory, "public"))).length, 2);
  const code = await readFile(output, "utf8");
  for (const sql of [
    initial + " union all " + initial,
    "select NULL::varchar id, 'test' as name, 1 n",
    "select '1' id, 'xx' as name",
  ]) {
    await assert.rejects(build(base, await snapshot("bad", sql)), /unique|same columns/);
    assert.equal(await readFile(output, "utf8"), code);
  }
  await build(base, base);
  assert.equal((await (await open())("label")).length, 3);
  assert.deepEqual(await find("gone"), []);
});

test("insert only, delete all, and restore a deleted key with a new value", async (t) => {
  const { snapshot, build, open } = await setup(t);
  const base = await snapshot("base", initial);
  const append = await snapshot("append", initial + " union all select '05','new label',4");
  await build(base, append);
  assert.equal((await (await open())("label")).length, 4);
  const empty = await snapshot("empty", initial + " limit 0");
  await build(base, empty);
  assert.deepEqual(await (await open())("label"), []);
  const restored = await snapshot("restore", "select '02' id, 'new label' as name, 42 n");
  await build(base, restored);
  assert.deepEqual(await (await open())("label"), [{ id: "02", name: "new label", n: 42 }]);
});

test("starts from an empty table and keeps distinct large integer keys", async (t) => {
  const { snapshot, build, open } = await setup(t);
  const rows =
    "select * from (values (9007199254740992::bigint,'match before'),(9007199254740993::bigint,'match stays')) t(id,name)";
  const empty = await snapshot("empty", rows + " limit 0");
  const base = await snapshot("base", rows);
  const next = await snapshot("next", rows + " where id=9007199254740993");
  await build(empty, base);
  assert.equal((await (await open())("match")).length, 2);
  await build(base, next);
  assert.deepEqual(await (await open())("match"), [{ id: 9007199254740993n, name: "match stays" }]);
});

test("missing exclusion data never exposes old matches and a failed load can be retried", async () => {
  const { combineContains } = await import("static-db-builder/engine/parquet/client");
  let calls = 0;
  const find = combineContains(
    "id",
    async () => [{ id: "1" }, { id: "2" }],
    undefined,
    async () => {
      if (++calls === 1) throw Error("offline");
      return [{ id: "1" }];
    },
  );
  await assert.rejects(find("old"), /offline/);
  assert.deepEqual(await Promise.all([find("old"), find("old")]), [[{ id: "2" }], [{ id: "2" }]]);
  assert.equal(calls, 2);
});

test("rejects damaged cached files before switching the entry point", async (t) => {
  const { snapshot, build, directory, output } = await setup(t);
  const base = await snapshot("base", initial);
  await build(base, base);
  const entry = await readFile(output, "utf8");
  const [folder] = await readdir(join(directory, "public"));
  await writeFile(join(directory, "public", folder, "manifest.json"), "{}");
  await assert.rejects(build(base, base), /Damaged index/);
  assert.equal(await readFile(output, "utf8"), entry);
});
