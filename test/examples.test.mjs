import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { createClient } from "static-db-builder/client";
import { build } from "static-db-builder/engine/parquet/internals";
import * as company from "../examples/company-resolver.ts";
import * as geo from "../examples/geocoder.ts";
import * as site from "../examples/udus.dev.ts";

const fixtures = [
  [
    company,
    "select '東京書店' as core, '01001' as local_government_code, '0001' as legal_entity_number, '会社' as legal_form, '東京書店' as name, null::varchar as former, 1 as town",
    async (io) => [
      await company.candidates(io, "東京書店", "01001"),
      await company.candidates(io, "東京", "01001"),
    ],
  ],
  [
    geo,
    "select 'あお' as name_key, 3 as name_bucket, '青' as name, '01001' as local_government_code, null::int as chome, null::varchar as small_administrative_unit, [1,null,2] as numbers union all select 'あか', 4, '赤', '01001', null, null, null",
    async (io) => [await geo.candidates(io, "あお"), await geo.candidates(io, "あか")],
  ],
  [
    site,
    "select * from (values ('abc','/b','ABC'),('abc','/a','Abc')) x(key,id,title)",
    async (io) => [await site.links(io, "AB"), await site.links(io, "")],
  ],
];
test("each example runs unchanged on JSON and Parquet", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "sdb-examples-"));
  const engine = await DuckDBInstance.create(":memory:");
  const db = await engine.connect();
  t.after(async () => {
    db.closeSync();
    engine.closeSync();
    await rm(outDir, { recursive: true, force: true });
  });
  const io = { files: async (path) => Uint8Array.from(await readFile(join(outDir, path))).buffer };
  for (const [example, sql, query] of fixtures) {
    const path = join(outDir, "example.parquet");
    await db.run("copy (" + sql + ") to '" + path + "' (format parquet)");
    let expected;
    for (const format of ["parquet", "json"]) {
      const { indexes, auxiliary, destination } = example;
      await build({
        indexes,
        auxiliary,
        destination,
        outDir,
        format,
        source: { files: [path], version: "test" },
      });
      const answers = await query(io);
      for (const rows of answers) assert.ok(rows.length);
      if (example === company) {
        const db = await createClient({ indexes, destination }, io);
        const expectedRow = {
          core: "東京書店",
          local_government_code: "01001",
          legal_entity_number: "0001",
          legal_form: "会社",
          name: "東京書店",
          former: null,
          town: 1,
        };
        assert.deepEqual(await db.companies.byNumber("0001"), [expectedRow]);
        assert.deepEqual(answers, [[expectedRow], [expectedRow]]);
        assert.deepEqual(await company.candidates(io, "東京", "99999"), []);
      }
      if (example === site)
        assert.deepEqual(
          answers.map((rows) => rows.map((r) => r.href)),
          [
            ["/a", "/b"],
            ["/b", "/a"],
          ],
        );
      if (example === geo) {
        assert.deepEqual(answers[0][0].numbers, [1, 2]);
        assert.deepEqual(answers[1][0].numbers, []);
      }
      if (expected) assert.deepEqual(answers, expected);
      expected = answers;
    }
  }
});
