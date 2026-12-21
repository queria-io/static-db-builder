import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { DuckDBInstance } from "@duckdb/node-api";
import { all, integer, list, prefix, table, text } from "static-db-builder";
import { build } from "static-db-builder/build";

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "sdb pull-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const instance = await DuckDBInstance.create(join(cwd, "data.db"));
  const db = await instance.connect();
  try {
    await db.run(`create table articles(id integer not null,title varchar not null,tags varchar[]);
      insert into articles values (1,'A',['foo']);
      copy articles to '${cwd}/one.parquet' (format parquet);
      copy (select * replace ([null::varchar] as tags) from articles) to '${cwd}/null.parquet' (format parquet);
      copy (select * exclude(id) from articles) to '${cwd}/missing.parquet' (format parquet);
      copy (select * replace (id::varchar as id) from articles) to '${cwd}/type.parquet' (format parquet);
      copy (select * replace (null::varchar as title) from articles) to '${cwd}/blank.parquet' (format parquet);
      copy (select *,1 as extra from articles) to '${cwd}/extra.parquet' (format parquet);`);
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  return cwd;
}

for (const catalog of [true, false]) {
  test(
    "pull writes only initial logical columns from " + (catalog ? "catalog" : "Parquet"),
    async (t) => {
      const cwd = await fixture(t);
      const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
      const config = catalog
        ? { source: { catalog: "data.db", version: "v1" }, schema: "main", table: "articles" }
        : { source: { files: ["one.parquet"], version: "v1" } };
      await writeFile(join(cwd, "sdb.config.ts"), "export default " + JSON.stringify(config));
      const run = () => spawnSync(process.execPath, [cli, "pull"], { cwd, encoding: "utf8" });
      const ok = run();
      assert.equal(ok.status, 0, ok.stderr);
      const schema = join(cwd, "sdb.schema.ts");
      const code = await readFile(schema, "utf8");
      assert.ok(code.includes(catalog ? "id: integer()" : "id: nullable(integer())"));
      assert.match(code, /tags: nullable\(list\(nullable\(text\(\)\)\)\)/);
      assert.doesNotMatch(code, /v1|BYTE_ARRAY|parquet|indexes/);
      await writeFile(schema, code + "// user edit\n");
      const twice = run();
      assert.notEqual(twice.status, 0);
      assert.match(twice.stderr, /already exists/);
      assert.equal(await readFile(schema, "utf8"), code + "// user edit\n");
    },
  );
}

test("input drift stops a build before the previous release is replaced", async (t) => {
  const cwd = await fixture(t);
  const articles = table({ id: integer(), title: text(), tags: list(text()) });
  const cfg = {
    outDir: cwd,
    destination: {
      host: "workers-assets",
      path: "data",
      manifest: "index.json",
      pin: { bundled: true },
    },
    indexes: { suggest: prefix(articles.title) },
    auxiliary: { articles: all(articles, { optional: true }) },
  };
  const run = (name) =>
    build({ ...cfg, source: { version: name, files: [join(cwd, name + ".parquet")] } });
  await run("one");
  const manifest = () => readFile(join(cwd, "data/index.json"), "utf8");
  const first = await manifest();
  assert.equal(JSON.parse(first).tables.articles.kind, "plain");
  for (const [name, error] of [
    ["missing", /suggest.id expected integer.*missing column.*declaration/],
    ["type", /suggest.id expected integer.*VARCHAR.*cast/],
    ["blank", /suggest.title expected text.*NULL.*nullable/],
    ["null", /suggest.tags expected list.*NULL.*nullable/],
    ["extra", /Unexpected column suggest.extra.*remove/],
  ]) {
    await assert.rejects(run(name), error);
    assert.equal(await manifest(), first);
  }
});

test("reject values not representable by JavaScript Date or JSON numbers", async () => {
  const { verifySource } = await import("../dist/pull.js");
  const { timestamp, real, date, nullable } = await import("static-db-builder");
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    const check = (value, type) =>
      verifySource(db, "(select " + value + " as v)", "events", { v: nullable(type) });
    await check("timestamp '2026-01-01 00:00:00.123'", timestamp());
    await check("NULL::date", date());
    await assert.rejects(
      check("timestamp '2026-01-01 00:00:00.123456'", timestamp()),
      /sub-millisecond/,
    );
    await assert.rejects(check("date '300000-01-01'", date()), /invalid dates/);
    await assert.rejects(check("'Infinity'::double", real()), /non-finite/);
  } finally {
    db.closeSync();
    instance.closeSync();
  }
});
