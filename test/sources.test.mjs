import { createHash } from "node:crypto";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeSource } from "static-db-builder/build";
import { build } from "static-db-builder/engine/parquet/internals";
import { csv } from "static-db-builder/source/csv";
import { parquet } from "static-db-builder/source/parquet";
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals";
import { bigint, table, text } from "static-db-builder";
import { contains, exact, prefix } from "static-db-builder/engine/parquet/client";
import { all } from "static-db-builder/engine/parquet/internals";

const items = table({ id: text(), title: text(), category: text() });
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "sdb-input-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = { snapshotDir: join(root, "cache") };
  const file = join(root, "items'1.csv");
  const header = "id,title,category\n";
  await writeFile(file, header + '001,"大阪,地図",関西\n002,東京地図,関東\n');
  const config = {
    outDir: join(root, "public"),
    destination: {
      host: workersAssets(),
      path: "data",
      manifest: "manifest.json",
      pin: { bundled: true },
    },
    indexes: {
      byId: exact(items.id),
      suggest: prefix(items.title),
      search: contains(items.title, { document: items.id, filterBy: items.category }),
    },
  };
  const manifest = async () =>
    JSON.parse(await readFile(join(config.outDir, "data/manifest.json")));
  const client = () =>
    createClient(config, {
      files: async (p) => {
        try {
          return Uint8Array.from(await readFile(join(config.outDir, p))).buffer;
        } catch (e) {
          if (e.code === "ENOENT") return null;
          throw e;
        }
      },
    });
  return { root, options, file, header, config, client, manifest };
}

test("CSV, Parquet and pinned CSV rows agree on exact, prefix and filtered text", async (t) => {
  const { config, file, options, manifest, client, header } = await setup(t);
  const source = csv(file, options);
  let snapshot;
  await build({
    ...config,
    source: {
      async snapshot(ctx) {
        snapshot = await source.snapshot(ctx);
        await writeFile(file, header + "003,神戸地図,関西\n");
        return snapshot;
      },
    },
  });
  const first = await manifest();
  assert.equal(first.sourceVersion, snapshot.version);
  const saved = snapshot.tables.input.reusableFiles[0];
  assert.equal(snapshot.tables.input.bytes, saved.bytes);
  assert.deepEqual(
    snapshot.tables.input.schema.map((c) => c.name),
    ["id", "title", "category"],
  );
  const check = async () => {
    const db = await client();
    assert.deepEqual(await db.byId("001"), [{ id: "001", title: "大阪,地図", category: "関西" }]);
    assert.deepEqual(
      (await db.suggest("東京")).map((x) => x.id),
      ["002"],
    );
    assert.deepEqual(
      (await db.search("地図", { where: { category: "関西" } })).map((x) => x.id),
      ["001"],
    );
  };
  await check();
  await build({ ...config, source: parquet(saved.path, options) });
  assert.deepEqual(await manifest(), first);
  await check();
  await build({ ...config, source });
  assert.notEqual((await manifest()).sourceVersion, first.sourceVersion);
  assert.deepEqual(await (await client()).byId("001"), []);
  assert.equal((await (await client()).byId("003")).length, 1);
});

test("one snapshot supplies ordered parts, a second table and the document count", async (t) => {
  const { root, file, header, config, options, client, manifest } = await setup(t);
  const part = join(root, "part.csv"),
    categories = join(root, "categories.csv");
  await writeFile(part, header + "001,京都地図,関西\n");
  await writeFile(categories, "label\n関東\n関西\n");
  const labels = table({ label: text() });
  Object.assign(config, {
    table: "items",
    documents: "items",
    auxiliary: { categories: all(labels, { order: [labels.label] }) },
  });
  const source = csv({ items: [file, part], categories }, options);
  await build({ ...config, source });
  const first = await manifest();
  const db = await client();
  assert.deepEqual(
    (await db.byId("001")).map((r) => r.title),
    ["大阪,地図", "京都地図"],
  );
  assert.deepEqual((await db.categories.all()).map((r) => r.label).sort(), ["関東", "関西"]);
  await build({ ...config, source: csv({ categories, items: [file, part] }, options) });
  assert.deepEqual(await manifest(), first);
  await writeFile(categories, "label\n関東\n");
  await build({ ...config, source });
  assert.notEqual((await manifest()).sourceVersion, first.sourceVersion);
  assert.equal((await (await client()).categories.all()).length, 1);
});

test("reject mixed schemas and cache corruption without switching the live output", async (t) => {
  const { root, config, file, options, manifest } = await setup(t);
  const source = csv(file, options);
  await build({ ...config, source });
  const first = await manifest();
  const [saved] = (await readdir(options.snapshotDir)).filter((n) => n.endsWith(".parquet"));
  const bad = join(root, "bad.csv");
  await writeFile(bad, "title,id,category\nx,y,z\n");
  await assert.rejects(
    build({ ...config, source: csv([file, bad], options) }),
    /incompatible Parquet columns/,
  );
  await writeFile(join(options.snapshotDir, saved), "damaged");
  await assert.rejects(build({ ...config, source }), /Damaged source snapshot/);
  assert.deepEqual(await manifest(), first);
});

test("third-party source provides a logical view; deleted rows must stay out", async (t) => {
  const { config, client } = await setup(t);
  let opened = 0;
  const source = {
    async snapshot({ db }) {
      opened++;
      await db.run(
        "create temp view live as select * from (values ('x','大阪地図','関西'),('y','東京地図','関東')) t(id,title,category) where id <> 'x'",
      );
      return {
        version: "fixed",
        primary: "items",
        tables: { items: { relation: "live", schema: await describeSource(db, "live") } },
      };
    },
  };
  await build({ ...config, source });
  assert.equal(opened, 1);
  const db = await client();
  assert.deepEqual(await db.byId("x"), []);
  assert.deepEqual(
    (await db.search("地図")).map((r) => r.id),
    ["y"],
  );
});

test("do not put the source cache in the output directory", async (t) => {
  const { config, file } = await setup(t);
  await assert.rejects(
    build({ ...config, source: csv(file, { snapshotDir: join(config.outDir, "inputs") }) }),
    /outside the folder of the index/,
  );
});

test("FDL stops at expired, withdrawn and unknown versions before attaching anything", async (t) => {
  const { fdl } = await import("static-db-builder/source/fdl");
  const { config } = await setup(t);
  const commit = (n) => `019a2f10-0c4d-7e88-a1b2-${String(n).padStart(12, "0")}`;
  const listed = (n, state) => ({
    path: `commits/${commit(n)}.json`,
    "fdl:version": `${n}.0.0`,
    "fdl:commit": commit(n),
    ...state,
  });
  const list = {
    name: "items",
    resources: [
      listed(1, { path: `datapackage-${commit(1)}.json`, "fdl:expired": "2026-12-01T00:00:00Z" }),
      listed(2, { "fdl:withdrawn": "wrong rows" }),
    ],
  };
  const files = { "/items/datapackage.json": list };
  const server = createServer(({ url }, response) => {
    const found = files[url];
    response.writeHead(found ? 200 : 404).end(found && JSON.stringify(found));
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  t.after(() => server.close());
  const root = `http://127.0.0.1:${server.address().port}/items/`;
  const attempt = (options) => build({ ...config, source: fdl(root, options) });
  await assert.rejects(attempt(), /version withdrawn: 2\.0\.0/);
  await assert.rejects(attempt({ version: "1.0.0" }), /version expired/);
  await assert.rejects(attempt({ version: "^3" }), /no version \^3/);
  files["/items/datapackage.json"] = undefined;
  await assert.rejects(attempt(), /No FDL dataset at .*items.*: it has no datapackage\.json/);
  files["/items/fdl.json"] = {};
  await assert.rejects(attempt(), /is published with FDL 0\.x, which fdl\(\) cannot read/);
  files["/items/datapackage.json"] = list;
  assert.throws(() => fdl("./items"), /fdl\(\) takes the URL of a dataset, not \.\/items/);
  assert.throws(() => fdl(root, { version: "" }), /Missing FDL version/);
  assert.throws(() => fdl(root, { httpStore() {} }, { version: "1.0.0" }), /fdl\(\): unknown setting httpStore\. Use one of: version, schema/);
  assert.throws(() => fdl(root, { schema: "a.b" }), /a\.b/);
  await assert.rejects(
    build({ ...config, schema: "main", source: fdl(root) }),
    /Set the schema in the source/,
  );
});

test("CSV typed columns support numeric ranges and ordering while preserving text IDs", async (t) => {
  const { file, options, config, client, manifest } = await setup(t);
  await writeFile(file, "id,price\n001,10\n002,100\n003,2\n004,1\n");
  const products = table({ id: text(), price: bigint() });
  config.indexes = { byPrice: exact(products.price) };
  config.auxiliary = { prices: all(products, { order: [products.price] }) };
  const source = csv(file, { ...options, types: { price: "BIGINT" } });
  await build({
    ...config,
    source: {
      async snapshot(ctx) {
        const snap = await source.snapshot(ctx);
        const rows = await ctx.db.runAndReadAll(
          `SELECT id, price FROM ${snap.tables.input.relation} WHERE price BETWEEN 2 AND 10 ORDER BY price`,
        );
        assert.deepEqual(rows.getRows(), [
          ["003", 2n],
          ["001", 10n],
        ]);
        return snap;
      },
    },
  });
  const db = await client();
  const rows = await db.prices.all();
  assert.deepEqual(
    rows.map((r) => r.price),
    [1n, 2n, 10n, 100n],
  );
  assert.deepEqual(
    rows.filter((r) => r.price >= 2n && r.price <= 10n).map((r) => r.id),
    ["003", "001"],
  );
  assert.deepEqual(await db.byPrice(10n), [{ id: "001", price: 10n }]);
  const before = await manifest();
  await writeFile(file, "id,price\n001,10\n002,invalid\n");
  await assert.rejects(build({ ...config, source }), /convert|conversion/i);
  assert.deepEqual(await manifest(), before);
});

test("CSV keeps every line, or stops with the file and the line", async (t) => {
  const { file, options } = await setup(t);
  const db = await (await DuckDBInstance.create()).connect();
  const read = async (text, more) => {
    await writeFile(file, text);
    const { tables } = await csv(file, { ...options, ...more }).snapshot({ db });
    const rows = await db.runAndReadAll(`FROM ${tables.input.relation}`);
    return rows.getRowsJson();
  };
  const many = Array.from({ length: 3000 }, (_, i) => `${i},x\n`).join("");
  assert.deepEqual(await read("id,title\n1,a\n#2,b\n3,c\n"), [["1", "a"], ["#2", "b"], ["3", "c"]]);
  assert.deepEqual(await read("\uFEFFid,title\n1,a\n\n2,b"), [["1", "a"], ["2", "b"]]);
  assert.deepEqual(await read('id,title\r\n1,"a ""b"", c"\r\n'), [["1", 'a "b", c']]);
  // Without a fixed place for the header, the last line would become the header of an empty table.
  for (const text of [
    "id,title\n1,a\n1,a,b\n",
    'id,title\n1,"a\n2,b\n',
    "Sales\n\nid,title\n1,a\n",
    "\nid,title\n1,a\n",
    "\uFEFF\r\nid,title\r\n1,a\r\n",
    `id,title\n${many}1,a\r\n2,b\n`,
  ])
    await assert.rejects(read(text), (error) => error.message.startsWith(file + " cannot be read as CSV."));
  await assert.rejects(read(`id,title\n${many}1\n`), (error) =>
    error.message.startsWith(file + ", line 3002: ") && !error.message.includes("strict_mode"),
  );
  await assert.rejects(read("id,title\nx,a\n", { types: { id: "INTEGER" } }), /, line 2: [^]*"x" to 'INTEGER'/);
  await assert.rejects(read("id,title\n1,a\n", { types: { other: "INTEGER" } }), /other/);
});

const url = "https://example.org/shop/";
const commit = "01a2ca06-4485-75cc-abb7-ba50cafa2322";
const created = "2026-12-31T02:55:38Z";
// "mixed" is a release without fdl:version, listed after the releases of the previous format.
for (const kind of ["current", "legacy", "mixed"]) {
  test(`${kind} FDL commit`, async (t) => {
    const old = kind === "legacy";
    const id = "01900000-0000-7000-8000-000000000001";
    const path = old ? `commits/${commit}.json` : `datapackage-${commit}.json`;
    const body = JSON.stringify({
      $schema:
        "https://fdl.queria.io/" +
        (old ? "profiles/2/datapackage.json" : "schemas/v2/manifest.json"),
      name: "shop",
      [old ? "fdl:id" : "id"]: id,
      "fdl:commit": commit,
      created,
      resources: [],
    });
    const hash = "sha256:" + createHash("sha256").update(body).digest("hex");
    const before = {
      path: "commits/01900000-0000-7000-8000-000000000002.json",
      "fdl:commit": "01900000-0000-7000-8000-000000000002",
      "fdl:version": "1.0.0",
      hash,
    };
    const version = kind === "mixed" ? "2.0.0" : "1.0.0";
    const entry = {
      path,
      "fdl:commit": commit,
      ...(kind === "mixed" ? { name: version } : { "fdl:version": version }),
      hash,
    };
    const list = {
      $schema: "https://fdl.queria.io/schemas/v2/catalog.json",
      profile: "data-package-catalog",
      name: "shop",
      ...(old ? {} : { id }),
      resources: kind === "mixed" ? [before, entry] : [entry],
    };
    let descriptor = body;
    t.mock.method(globalThis, "fetch", async (target) => {
      if (target === url + "datapackage.json") return Response.json(list);
      assert.equal(target, url + path);
      return new Response(descriptor);
    });
    const { fdl } = await import("static-db-builder/source/fdl");
    const statements = [];
    const db = {
      async run(sql) { statements.push(sql); },
      async runAndReadAll() { return { getRows: () => [] }; },
    };
    const read = () => fdl(url, { version }).snapshot({ db, table: "items", requested: [] });
    const snapshot = await read();
    assert.equal(snapshot.version, commit);
    assert.equal(snapshot.createdAt, created);
    assert.ok(statements[1].includes("ENDPOINT '" + url + "rest/" + commit + "'"));
    statements.length = 0;
    descriptor += " ";
    await assert.rejects(read(), /SHA-256/);
    if (kind !== "mixed") {
      entry["fdl:withdrawn"] = "removed";
      await assert.rejects(read(), /withdrawn/);
      delete entry["fdl:withdrawn"];
    }
    entry["fdl:expired"] = created;
    await assert.rejects(read(), /expired/);
    assert.deepEqual(statements, []);
  });
}
