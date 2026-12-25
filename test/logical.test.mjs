import { workersAssets } from "static-db-builder/host/workers-assets";
import { layoutIn } from "./manifest.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DuckDBInstance } from "@duckdb/node-api";
import { table, integer, text, bigint, boolean, date, timestamp, real, nullable, list } from "static-db-builder";
import { prefix, exact, contains } from "static-db-builder/engine/parquet/client";
import { all } from "static-db-builder/engine/parquet/internals";
import { build } from "static-db-builder/engine/parquet/internals";
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals";

test("logical values survive a storage change, incompatible readers cannot publish", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "logical-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const catalog = join(outDir, "articles.db");
  const instance = await DuckDBInstance.create(catalog);
  const db = await instance.connect();
  try {
    await db.run(`create table articles as select * from (values
 (2,'東京B','東',9007199254740993::bigint,date '2021-04-05',timestamp '2021-04-05 01:02:03.004',1.5::double,true,null::varchar,['x',null]),
 (1,'東京A','西',-9007199254740993::bigint,date '1969-12-31',timestamp '1969-12-31 01:02:03',0,false,'ok',[]))
 x(id,title,city,num,day,ts,rating,active,note,tags)`);
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  const a = table({
    id: integer(),
    title: text(),
    city: text(),
    num: bigint(),
    day: date(),
    ts: timestamp(),
    rating: real(),
    active: boolean(),
    note: nullable(text()),
    tags: list(nullable(text())),
  });
  const destination = {
    host: workersAssets(),
    path: "data",
    manifest: "v.json",
    pin: { bundled: true },
  };
  const config = {
    source: { catalog, version: "1" },
    schema: "main",
    table: "articles",
    outDir,
    destination,
    indexes: {
      suggest: prefix(a.title),
      byName: exact(a.title),
      search: contains(a.title, { document: a.id, filterBy: a.city }),
    },
    auxiliary: { articles: all(a) },
  };
  const io = { files: async (path) => Uint8Array.from(await readFile(join(outDir, path))).buffer };
  await build(config);
  const m = JSON.parse(await readFile(join(outDir, "data/v.json")));
  assert.equal(layoutIn(m).format, "parquet");
  assert.equal(layoutIn(m).sdb, 4);
  const client = await createClient(config, io);
  const answers = [
    await client.suggest("東京"),
    await client.byName("東京B"),
    await client.articles.all(),
    await client.search("東京", { where: { city: "東" } }),
  ];
  const row = {
    id: 2,
    title: "東京B",
    city: "東",
    num: 9007199254740993n,
    day: new Date("2021-04-05"),
    ts: new Date("2021-04-05T01:02:03.004Z"),
    rating: 1.5,
    active: true,
    note: null,
    tags: ["x", null],
  };
  assert.deepEqual(
    answers[0].map((v) => v.id),
    [1, 2],
  );
  assert.deepEqual(answers[1], [row]);
  assert.deepEqual(answers[2][0], row);
  assert.deepEqual(await client.search("東京B", { where: { city: "東" } }), [row]);
  assert.equal((await client.search("東京")).length, 2);
  assert.deepEqual(answers[3], [row]);
  const changed = structuredClone(m);
  layoutIn(changed).logical.search_hot.num.kind = "real";
  await assert.rejects(createClient(config, { ...io, manifest: changed }), /search_hot.num/);
  layoutIn(m).logical.suggest.num.kind = "real";
  await assert.rejects(createClient(config, { ...io, manifest: m }), /suggest.num/);
  const previous = await readFile(join(outDir, "data/v.json"));
  await assert.rejects(
    build({ ...config, destination: { ...destination, reader: { versions: [1, 3] } } }),
    /Update the deployed reader/,
  );
  assert.deepEqual(await readFile(join(outDir, "data/v.json")), previous);
});
