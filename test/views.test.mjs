import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildProject, describeSource } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { all, exact } from "static-db-builder/engine/parquet";
import { local } from "static-db-builder/host/local";
import { csv } from "static-db-builder/source/csv";
import { views } from "static-db-builder/source/views";

async function setup(t, queries, indexes, limits) {
  const root = await mkdtemp(join(tmpdir(), "sdb-views-"));
  await mkdir(join(root, "node_modules"));
  await symlink(fileURLToPath(new URL("..", import.meta.url)), join(root, "node_modules/static-db-builder"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "prices.csv"), "item,area,price\na,east,1\na,west,2\nb,east,3\n");
  await writeFile(join(root, "items.csv"), "id,title\na,Water\nb,Tea\n");
  const source = csv(
    { prices: join(root, "prices.csv"), items: join(root, "items.csv") },
    { snapshotDir: join(root, "cache"), types: {} },
  );
  const output = join(root, "sdb.generated.ts");
  await buildProject({
    source: views(source, queries),
    indexes,
    host: local(join(root, "public/sdb")),
    output,
    ...(limits ? { limits } : {}),
  });
  const { search } = await import(pathToFileURL(output).href);
  return createClient(search, {
    files: (path) => readFile(join(root, "public", path)).then((b) => new Uint8Array(b).buffer, () => null),
  });
}

test("a view gives a key made from two columns", async (t) => {
  const db = await setup(
    t,
    { by_area: "select item || '/' || area as key, price from prices" },
    { by_area: { byKey: exact("key") } },
  );
  assert.deepEqual(await db.by_area.byKey("a/west"), [{ key: "a/west", price: "2" }]);
});

test("a view joins tables, and may replace a table it reads", async (t) => {
  const db = await setup(
    t,
    {
      prices: `with cheap as (select * from prices where price::integer < 3)
        select title, area, price::integer as price from cheap join items on items.id = cheap.item -- note`,
    },
    { prices: { all: all({ order: ["price"] }) }, items: { byId: exact("id") } },
  );
  assert.deepEqual(await db.prices.all(), [
    { title: "Water", area: "east", price: 1 },
    { title: "Water", area: "west", price: 2 },
  ]);
  assert.deepEqual(await db.items.byId("b"), [{ id: "b", title: "Tea" }]);
});

test("a view replaces a table that its source names without a schema", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-views-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = {
    async snapshot({ db }) {
      await db.run("create table items as select 1 as id");
      const schema = await describeSource(db, "items");
      return { version: "1", primary: "items", tables: { items: { relation: "items", schema } } };
    },
  };
  const { count } = await buildProject({
    source: views(source, { items: "select id + 1 as id from items" }),
    indexes: { items: { all: all() } },
    host: local(join(root, "sdb")),
    output: join(root, "sdb.generated.ts"),
  });
  assert.equal(count, 2);
});

test("a view that cannot be read stops the build with its name", async (t) => {
  const build = (sql) => setup(t, { v: sql }, { v: { all: all() } });
  await assert.rejects(build("select * from nothing"), /no table nothing/);
  await assert.rejects(build("select * from items, nothing"), /View v reads .*: nothing/);
  await assert.rejects(build("select * from main.items"), /View v reads main\.items/);
  await assert.rejects(build("select * from items; select 1"), /View v must be one SELECT/);
  await assert.rejects(build("delete from items"), /View v/);
});

test("limits.buildMemoryBytes sets the memory that the build may use", async (t) => {
  const queries = { settings: "select 'memory' as key, current_setting('memory_limit') as value from items limit 1" };
  const indexes = { settings: { byKey: exact("key") } };
  const read = async (limits) => (await (await setup(t, queries, indexes, limits)).settings.byKey("memory"))[0].value;
  assert.equal(await read(), "2.0 GiB");
  assert.equal(await read({ buildMemoryBytes: 512 * 1024 * 1024 }), "512.0 MiB");
  await assert.rejects(read({ buildMemoryBytes: 1000 }), /limits\.buildMemoryBytes/);
});
