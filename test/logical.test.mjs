import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  all,
  prefix,
  exact,
  fullText,
  table,
  integer,
  text,
  bigint,
  boolean,
  date,
  timestamp,
  real,
  nullable,
  list,
} from "static-db-builder";
import { build } from "static-db-builder/build";
import { createTableClient as createClient } from "static-db-builder/client";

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
    host: "workers-assets",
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
      search: fullText(a.title, { document: a.id, filterBy: a.city }),
    },
    auxiliary: { articles: all(a) },
  };
  const io = { files: async (path) => Uint8Array.from(await readFile(join(outDir, path))).buffer };
  let expected;
  for (const format of ["parquet", "json"]) {
    await build({ ...config, format });
    const m = JSON.parse(await readFile(join(outDir, "data/v.json")));
    assert.equal(m.format, format);
    assert.equal(m.sdb, 4);
    if (format === "json") {
      execFileSync(process.execPath, [
        "--conditions=sdb-json",
        "--input-type=module",
        "-e",
        `
     import {createTableClient as createClient} from 'static-db-builder/client';
     import {readFile} from 'node:fs/promises';
     import {join} from 'node:path';
     const db=await createClient({indexes:{},auxiliary:{articles:{kind:'plain',order:[]}},destination:${JSON.stringify(destination)}},
     {files:async path=>Uint8Array.from(await readFile(join(process.argv[1],path))).buffer});
     if((await db.articles.all())[0].num!==9007199254740993n) throw Error('lost bigint');
   `,
        outDir,
      ]);
    }
    const client = await createClient(config, io);
    const answers = [
      await client.suggest("東京"),
      await client.byName("東京B"),
      await client.articles.all(),
      await client.search({ text: "東京", where: { city: "東" } }),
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
    const [match] = await client.search({ text: "東京B", where: { city: "東" } });
    assert.deepEqual(match.matchedTerms, ["京B", "東京"]);
    assert.equal(match.score, Math.log(2));
    const both = await client.search(
      { text: "東京", where: { city: "東" } },
      { includeUnfiltered: true },
    );
    assert.deepEqual(both.filtered, answers[3]);
    assert.equal(both.unfiltered.length, 2);
    assert.deepEqual(answers[3], [{ row, score: 0, matchedTerms: ["東京"] }]);
    if (expected) assert.deepEqual(answers, expected);
    expected = answers;
    const changed = structuredClone(m);
    changed.logical.search_hot.num.kind = "real";
    await assert.rejects(createClient(config, { ...io, manifest: changed }), /search_hot.num/);
    m.logical.suggest.num.kind = "real";
    await assert.rejects(createClient(config, { ...io, manifest: m }), /suggest.num/);
  }
  const previous = await readFile(join(outDir, "data/v.json"));
  for (const reader of [
    { versions: [1, 3], formats: ["json"] },
    { versions: [4], formats: ["parquet"] },
  ]) {
    await assert.rejects(
      build({ ...config, format: "json", destination: { ...destination, reader } }),
      /Update the deployed reader/,
    );
    assert.deepEqual(await readFile(join(outDir, "data/v.json")), previous);
  }
});
