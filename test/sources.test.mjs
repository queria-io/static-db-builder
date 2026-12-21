import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, csv, parquet, describeSource } from "static-db-builder/build";
import { createTableClient as createClient } from "static-db-builder/client";
import { all, bigint, exact, fullText, prefix, table, text } from "static-db-builder";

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
      host: "workers-assets",
      path: "data",
      manifest: "manifest.json",
      pin: { bundled: true },
    },
    indexes: {
      byId: exact(items.id),
      suggest: prefix(items.title),
      search: fullText(items.title, { document: items.id, filterBy: items.category }),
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

test("CSV, Parquet and pinned CSV rows agree on exact, prefix and filtered full text", async (t) => {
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
  assert.equal(first.version, snapshot.version);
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
      (await db.search({ text: "地図", where: { category: "関西" } })).map((x) => x.row.id),
      ["001"],
    );
  };
  await check();
  await build({ ...config, source: parquet(saved.path, options) });
  assert.deepEqual(await manifest(), first);
  await check();
  await build({ ...config, source });
  assert.notEqual((await manifest()).version, first.version);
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
  assert.notEqual((await manifest()).version, first.version);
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
    (await db.search({ text: "地図" })).map((r) => r.row.id),
    ["y"],
  );
});

test("do not put the source cache in the output directory", async (t) => {
  const { config, file } = await setup(t);
  await assert.rejects(
    build({ ...config, source: csv(file, { snapshotDir: join(config.outDir, "inputs") }) }),
    /outside outDir/,
  );
});

test("FDL propagates the client's withdrawn version error without bypassing it", async () => {
  const { fdl } = await import("static-db-builder/build");
  const source = fdl("https://example.invalid/", {
    httpStore: () => ({ text: () => assert.fail("unexpected fallback") }),
    resolve: async () => "v1",
    readVersion: async () => {
      throw Error("withdrawn");
    },
  });
  await assert.rejects(source(), /withdrawn/);
});

test("do not bypass retention checks with an older FDL resolver", async (t) => {
  const { config } = await setup(t);
  const { fdl } = await import("static-db-builder/build");
  const source = fdl("https://example.invalid/", {
    resolve: async () => "v1",
    httpStore: () => ({ text: async () => null }),
  });
  await assert.rejects(build({ ...config, source }), /requires readVersion/);
});

test("FDL pins an explicit version and never falls back to main", async (t) => {
  const { fdl } = await import("static-db-builder/build");
  const { config } = await setup(t);
  const client = {
    httpStore: () => ({ text: async () => assert.fail("unexpected fallback") }),
    resolve: async () => assert.fail("unexpected main lookup"),
    readVersion: async (_, id) => {
      if (id === "expired" || id === "withdrawn") throw Error(id);
      return { record: { id, created_at: "2026-12-01" } };
    },
  };
  const url = "https://example.invalid/";
  assert.deepEqual(await fdl(url, client, { version: "v2" })(), {
    version: "v2",
    catalog: "ducklake:https://example.invalid/versions/v2/metadata.db",
    createdAt: "2026-12-01",
  });
  for (const version of ["expired", "withdrawn"]) {
    await assert.rejects(build({ ...config, source: fdl(url, client, { version }) }), {
      message: version,
    });
  }
  await assert.rejects(fdl(url, client, { version: "" })(), /Missing FDL version/);
  await assert.rejects(
    fdl(url, { ...client, readVersion: undefined }, { version: "v2" })(),
    /requires readVersion/,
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
