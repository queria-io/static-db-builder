import { objectStorage } from "static-db-builder/host/object-storage";
import { layoutIn, parquetTarget } from "./manifest.mjs";
import { prepareIndexes } from "../dist/plugins/engine/parquet/prepare.js";
import { zstdDecompressSync } from "node:zlib";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DuckDBInstance } from "@duckdb/node-api";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parquetReadObjects } from "hyparquet";
import { bigint, nullable, table, text } from "static-db-builder";
import { exact, inverted } from "static-db-builder/engine/parquet/client";
import { layoutOf, open, plan, verifyLayout } from "static-db-builder/engine/parquet/internals";
import { build } from "static-db-builder/engine/parquet/internals";
import { prepareTerms } from "../dist/plugins/engine/parquet/inverted-build.js";
import { checkReads, waves } from "static-db-builder/check";
const match = { key: (q) => q, rows: 10, accept: () => true, order: ["id"] };
const items = table({ id: text(), label: text(), zone: nullable(text()) });
const words = inverted(items.label, { document: items.id, filterBy: items.zone });
const west = { where: { zone: "west" } };
const destination = {
  host: objectStorage(),
  path: "objects/r1",
  manifest: "meta.json",
  pin: { version: "r1" },
};
const target = parquetTarget(destination);
test("compile and read a non-numeric filtered index and two exact indexes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-plugin-"));
  const instance = await DuckDBInstance.create(":memory:");
  const con = await instance.connect();
  t.after(async () => {
    con.closeSync();
    instance.closeSync();
    await rm(root, { recursive: true, force: true });
  });
  const indexes = {
    first: exact("label", match),
    second: exact("label", match),
    words,
  };
  const tables = plan(indexes);
  await con.run(
    "attach ':memory:' as c;create table items as select * from (values ('1','ABAB','west'),('2','ABC','east'),('1','𠮷','west')) x(id,label,zone)",
  );
  await build(con, tables, "main", root, "r1", null, {
    destination,
    prepare: () => prepareIndexes(con, indexes, "items"),
  });
  const manifest = layoutIn(JSON.parse(await readFile(join(root, "objects/r1/meta.json"))));
  for (const table of Object.values(manifest.tables)) {
    if (table.kind === "hash" || table.kind === "filtered")
      assert.equal(table.hash, `bucket[${table.buckets}]`);
  }
  assert.equal(verifyLayout(tables, manifest, target), "r1");
  const db = open(manifest, target);
  const read = async (p) => {
    try {
      return await parquetReadObjects({
        file: new Uint8Array(await readFile(join(root, p))).buffer,
        compressors: { ZSTD: (data) => zstdDecompressSync(data) },
      });
    } catch (e) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
  };
  const { terms, matches } = indexes.words.bind(db, "words", read);
  const found = await terms("AB");
  assert.deepEqual(found, [{ text: "AB", df: 2, idf: 0 }]);
  const row = { id: "1", label: "ABAB", zone: "west" };
  assert.deepEqual(await matches(found, west), [{ row, terms: found }]);
  assert.equal((await matches(found)).length, 2);
  assert.equal((await terms("𠮷"))[0].df, 1);
  assert.equal((await indexes.second.bind(db, "second", read)("ABAB"))[0].id, "1");
  assert.throws(() => db.bucket("words_hot", null));
  assert.throws(() => open(manifest, { ...target, path: "../bad" }));
  assert.throws(() => open(manifest, { ...target, manifest: "../bad.json" }));
  assert.throws(() => open(manifest, { ...target, pin: { bundled: true } }));
});
test("unrestricted hot term fan-out trips the individual budget", async () => {
  const query = async (options) => {
    const db = open(
      {
        ...layoutOf(plan({ words }), "r1", destination, () => 64),
        filtered: { words_rare: { AB: 1 } },
      },
      destination,
    );
    const result = await waves(
      async (read) => {
        const client = words.bind(db, "words", read);
        await client.matches(await client.terms("AB"), options);
        return "same";
      },
      async (p) => (p.includes("words_terms") ? [{ g: "AB", idf: 1, df: 2 }] : []),
    );
    return { ...result, bytes: 1 };
  };
  const a = await query(west),
    b = await query();
  assert.equal(a.reads, 2);
  assert.equal(b.reads, 66);
  assert.throws(() => checkReads(Array(641).fill(a), [b, ...Array(640).fill(a)], [0]), /sentinel/);
});

test("missing filter value uses a dedicated bucket when enabled, blank text always fails", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function write(value, nullBucket = false) {
    const d = await DuckDBInstance.create(":memory:");
    const con = await d.connect();
    try {
      await con.run(
        "attach ':memory:' as c;create table c.main.segments as select 1 as tag, " +
          value +
          "::varchar as zone",
      );
      return await build(
        con,
        {
          segments: {
            kind: "filtered",
            group: "tag",
            column: "zone",
            nullBucket,
            buckets: 3,
            order: [],
          },
        },
        "main",
        root,
        "r1",
        null,
        { destination },
      );
    } finally {
      con.closeSync();
      d.closeSync();
    }
  }
  await assert.rejects(write("NULL"), /missing filter value/);
  await assert.rejects(write("''", true), /empty filter value/);
  assert.equal(
    (await write("NULL", true)).checked.segments,
    process.env.CI === "true" && process.env.SDB_CI_REPRODUCE === "1" ? 1 : undefined,
  );
  const manifest = layoutIn(JSON.parse(await readFile(join(root, "objects/r1/meta.json"))));
  assert.equal(manifest.tables.segments.hash, "bucket[3]");
  assert.ok((await readFile(join(root, "objects/r1/parquet/segments/1/3.parquet"))).length);
});

test("reuse token lists only within one pass and preserve projected column names", async (t) => {
  const instance = await DuckDBInstance.create(":memory:", { threads: "1" });
  const db = await instance.connect();
  t.after(() => {
    db.closeSync();
    instance.closeSync();
  });
  const names = { dictionary: "words", postings: "cold" };
  const options = {
    key: "source_row",
    id: "payload",
    filterBy: "tokens",
    projection: ["tokens", "source_row", "payload"],
    size: 2,
  };
  await db.run(
    "create temp table rows_in as select 'X' tokens, 'AAAA' source_row, 1 payload, 'hidden' extra",
  );
  for (const [key, token] of [
    ["AAAA", "AA"],
    ["𠮷", "𠮷"],
  ]) {
    await db.run(`update rows_in set source_row='${key}'`);
    await prepareTerms(db, "rows_in", options, names);
    const result = await db.runAndReadAll("select * from cold");
    assert.deepEqual(result.columnNames(), ["g", "tokens", "source_row", "payload"]);
    assert.deepEqual(result.getRowObjects(), [
      { g: token, tokens: "X", source_row: key, payload: 1 },
    ]);
  }
});

test("automatic text preserves selection order and filter scope on hash collisions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-terms-"));
  const instance = await DuckDBInstance.create(":memory:", { threads: "1" });
  const db = await instance.connect();
  t.after(async () => {
    db.closeSync();
    instance.closeSync();
    await rm(root, { recursive: true, force: true });
  });
  const source = join(root, "input.parquet");
  await db.run(
    `copy (select * from (values ('2','AB','west'),('1','AB','east'),('3','BC','west')) x(id,label,zone)) to '${source.replaceAll("'", "''")}' (format parquet)`,
  );
  const indexes = { words };
  const { build: generate } = await import("static-db-builder/engine/parquet/internals");
  await generate({
    source: { version: "r1", files: [source] },
    indexes,
    destination,
    outDir: root,
  });
  const manifest = layoutIn(JSON.parse(await readFile(join(root, "objects/r1/meta.json"))));
  assert.equal(verifyLayout(plan(indexes), manifest, target), "r1");
  assert.equal(manifest.tables.words_rare.buckets, 1);
  assert.equal(manifest.tables.words_rare.batchSize, undefined);

  const { terms, matches } = words.bind(open(manifest, target), "words", async (path) => {
    return parquetReadObjects({
      file: new Uint8Array(await readFile(join(root, path))).buffer,
      compressors: { ZSTD: (data) => zstdDecompressSync(data) },
    });
  });
  const found = (await terms("ABC")).sort((a, b) => a.df - b.df);
  assert.deepEqual(
    (await matches(found, west)).map((hit) => [hit.row.id, hit.terms.map((term) => term.text)]),
    [
      ["3", ["BC"]],
      ["2", ["AB"]],
    ],
  );
  assert.deepEqual(
    (await matches(found.slice(0, 1))).map((hit) => hit.row.id),
    ["3"],
  );
});

test("exact and postings share a large-key map without confusing row count with DF", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-skew-"));
  const instance = await DuckDBInstance.create(":memory:", { threads: "1" });
  const db = await instance.connect();
  t.after(async () => {
    db.closeSync();
    instance.closeSync();
    await rm(root, { recursive: true, force: true });
  });
  const source = join(root, "input.parquet");
  await db.run(
    `copy (select 'one' as id, 'AB' as label, 'west' as zone,md5(i::varchar) as payload from range(6000) r(i)) to '${source.replaceAll("'", "''")}' (format parquet)`,
  );
  const skewed = table({ id: text(), label: text(), zone: text(), payload: text() });
  const words = inverted(skewed.label, { document: skewed.id, filterBy: skewed.zone });
  const { build: generate } = await import("static-db-builder/engine/parquet/internals");
  await generate({
    source: { version: "r1", files: [source] },
    indexes: { labels: exact("label", { ...match, rows: undefined }), words },
    destination,
    outDir: root,
  });
  const manifest = layoutIn(JSON.parse(await readFile(join(root, "objects/r1/meta.json"))));
  assert.equal(manifest.sdb, 4);
  assert.ok(manifest.large.labels.AB >= manifest.tables.labels.buckets);
  assert.equal(manifest.large.words_terms, undefined);
  const part = manifest.large.words_rare.AB;
  assert.equal(part, manifest.tables.words_rare.buckets);
  assert.throws(() => open({ ...manifest, sdb: 3, large: undefined }, target));
  assert.throws(
    () => open({ ...manifest, large: { words_rare: { AB: 0 } } }, target),
    /invalid dedicated/,
  );
  const paths = [];
  const dbIndex = open(manifest, target);
  const read = async (path) => {
    paths.push(path);
    return parquetReadObjects({
      file: new Uint8Array(await readFile(join(root, path))).buffer,
      compressors: { ZSTD: (data) => zstdDecompressSync(data) },
    });
  };
  const { terms, matches } = words.bind(dbIndex, "words", read);
  assert.equal((await matches(await terms("AB"))).length, 6000);
  assert.ok(paths[1].endsWith("/words_rare/" + part + ".parquet"));
  assert.equal((await dbIndex.get(read, "labels", "AB")).length, 6000);
  assert.ok(paths[2].endsWith("/labels/" + manifest.large.labels.AB + ".parquet"));
});

test("only over-budget terms use filter buckets, independent of document count", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-filter-"));
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  t.after(async () => {
    db.closeSync();
    instance.closeSync();
    await rm(root, { recursive: true, force: true });
  });
  const source = join(root, "input.parquet");
  await db.run(`copy (select i as id, label, case i%3 when 0 then null when 1 then 'west' else 'east' end as zone,
    if(label='AB',md5(i::varchar),'') as payload from range(5000) r(i) cross join (values ('AB'),('CD')) x(label))
    to '${source}' (format parquet)`);
  const wide = table({ id: bigint(), label: text(), zone: nullable(text()), payload: text() });
  const words = inverted(wide.label, { document: wide.id, filterBy: wide.zone });
  const indexes = { words };
  await build({ source: { files: [source], version: "r1" }, indexes, destination, outDir: root });
  const files = async (p) => {
    try {
      return new Uint8Array(await readFile(join(root, p))).buffer;
    } catch (err) {
      if (err.code === "ENOENT") return null;
      throw err;
    }
  };
  const manifest = layoutIn(JSON.parse(await readFile(join(root, "objects/r1/meta.json"))));
  assert.deepEqual(Object.keys(manifest.filtered.words_rare), ["AB"]);
  assert.equal(manifest.tables.words_hot.hash, "bucket[2]");
  const dbIndex = open(manifest, target);
  const { decompress } = await import("fzstd");
  const read = async (path) => {
    const file = await files(path);
    return file ? parquetReadObjects({ file, compressors: { ZSTD: (b) => decompress(b) } }) : [];
  };
  const all = await dbIndex.getMany(read, "words_rare", ["AB", "CD", "AB"]);
  assert.equal(all.length, 10000);
  assert.equal(all.filter((row) => row.zone === null).length, 3334);
  assert.equal(
    Object.values(manifest.allocation).reduce((a, b) => a + b, 1),
    JSON.parse(await readFile(join(root, "objects/r1/meta.json"))).files,
  );
  assert.throws(() => open({ ...manifest, filtered: undefined }, target), /filter layout/);
  const { createTableClient: createClient } = await import("static-db-builder/engine/parquet/internals");
  const paths = [];
  const client = await createClient(
    { indexes, destination },
    { files, onRead: (p) => paths.push(p) },
  );
  for (const term of ["AB", "CD"]) {
    const hits = await client.words.matches(await client.words.terms(term), west);
    assert.equal(hits.length, 1667);
    assert.ok(hits.every((r) => r.row.zone === "west"));
    assert.ok(paths.at(-1).includes(term === "AB" ? "words_hot/" : "words_rare/"));
  }
});

test("a custom index prepares its own relation and reads it through the client", async (t) => {
  const { createTableClient: createClient } = await import("static-db-builder/engine/parquet/internals");
  const outDir = await mkdtemp(join(tmpdir(), "sdb-custom-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const catalog = join(outDir, "input.db");
  const instance = await DuckDBInstance.create(catalog);
  const db = await instance.connect();
  try {
    await db.run("create table items as select 'Mixed' as label");
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  const folded = {
    tables: (name) => ({ [name]: { by: "key", key: "folded", order: [] } }),
    async prepare(name, { db, rows }) {
      await db.run(
        `create or replace temp view folded_rows as select label, lower(label) as folded from ${rows}`,
      );
      return { [name]: "folded_rows" };
    },
    bind(reader, name, read) {
      return (q) => reader.get(read, name, q.toLowerCase());
    },
  };
  const config = {
    source: { catalog, version: "r1" },
    schema: "main",
    table: "items",
    indexes: { folded },
    outDir,
    destination,
  };
  await build(config);
  const client = await createClient(config, {
    files: async (path) => new Uint8Array(await readFile(join(outDir, path))).buffer,
  });
  assert.deepEqual(await client.folded("MIXED"), [{ label: "Mixed", folded: "mixed" }]);
});
