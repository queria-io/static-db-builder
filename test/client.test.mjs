import { objectStorage } from "static-db-builder/host/object-storage";
import { layoutIn, manifestOf, parquetTarget } from "./manifest.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DuckDBInstance } from "@duckdb/node-api";
import { exact, fullText, exactThenText } from "static-db-builder";
import { createTableClient as createClient, loadManifest } from "static-db-builder/client";
import { build, defaultPlanner } from "static-db-builder/build";

const destination = {
  host: objectStorage(),
  path: "objects/r1",
  manifest: "index.json",
  pin: { version: "r1" },
};
const match = { key: (q) => q, accept: () => true, order: ["id"] };
const indexes = {
  byName: exact("label", match),
  byText: fullText("label", {
    ...match,
    document: "id",
    filterBy: "zone",
    filterValues: () => new Set(["west"]),
    maxTerms: 8,
    unfilteredDfLimit: 1,
    tokenize: "bigram",
  }),
};
const queries = { search: exactThenText(indexes, { exact: "byName", text: "byText" }) };
const auxiliary = { zones: { kind: "plain", order: ["zone"] } };

test("configuration selects a planner, named searches and whole tables with no schema file", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "sdb-client-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const catalog = join(outDir, "input.db");
  const instance = await DuckDBInstance.create(catalog);
  const db = await instance.connect();
  try {
    await db.run(
      "create table items as select * from (values ('1','ABAB','west'),('2','ABC','east'),('3','XYZ','east')) t(id,label,zone); create table zones as select distinct zone from items",
    );
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  const calls = [];
  const planner = {
    plan(...args) {
      const tables = defaultPlanner.plan(...args);
      tables.byName.buckets = 7;
      return tables;
    },
    write(ctx) {
      calls.push("write");
      return defaultPlanner.write(ctx);
    },
    open(...args) {
      calls.push("open");
      return defaultPlanner.open(...args);
    },
  };
  const config = {
    indexes,
    queries,
    auxiliary,
    destination,
    source: { catalog, version: "r1" },
    schema: "main",
    table: "items",
    outDir,
    planner,
  };
  await build(config);
  const paths = [];
  const files = async (path) => {
    paths.push(path);
    try {
      return new Uint8Array(await readFile(join(outDir, path))).buffer;
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  };
  const client = await createClient(config, { files });
  assert.deepEqual(calls, ["write", "open"]);
  assert.equal(paths.length, 1);
  const [a, b] = await Promise.all([client.zones.all(), client.zones.all()]);
  assert.deepEqual(a, [{ zone: "east" }, { zone: "west" }]);
  assert.deepEqual(a, b);
  assert.equal(paths.length, 2);
  assert.equal((await client.byName("ABC"))[0].id, "2");
  assert.deepEqual(
    (await client.byText("AB")).map((r) => r.row.id),
    ["1"],
  );
  assert.deepEqual(
    await client.search(["ABC", "AB"], {
      resolveExact: (_, matches) => matches[0]?.id ?? null,
      resolveText: (_q, _rows, filtered) => filtered[0]?.row.id,
    }),
    ["2", "1"],
  );
  const fallback = { resolveExact: () => null, resolveText: (_q, _rows, hits) => hits };
  const direct = await client.byText("ABAB");
  assert.equal(direct.length, 1);
  assert.deepEqual(direct[0].matchedTerms, ["BA", "AB"]);
  // DuckDB ln and Math.log can differ by a final bit.
  assert.ok(Math.abs(direct[0].score - (Math.log(3) + Math.log(3 / 2))) < 1e-14);
  assert.deepEqual(await client.search(["ABAB"], fallback), [direct]);
  const both = await client.byText("ABAB", { includeUnfiltered: true });
  assert.deepEqual(both.filtered, direct);
  assert.deepEqual(both.unfiltered[0].matchedTerms, ["BA"]);
  assert.deepEqual(await client.search(["ABAB"], { ...fallback, includeUnfiltered: true }), [both]);
  const manifest = await loadManifest(destination, files);
  assert.equal(layoutIn(manifest).tables.byName.buckets, 7);
  // Field order participates in the published revision digest.
  assert.deepEqual(Object.keys(layoutIn(manifest).tables.byText_hot), [
    "kind",
    "column",
    "group",
    "nullBucket",
    "buckets",
    "path",
    "hash",
  ]);
  await assert.rejects(
    createClient(config, { manifest: { ...manifest, version: "r2" }, files }),
    /invalid index version/,
  );
  await assert.rejects(
    createClient(config, { manifest: manifestOf({ ...layoutIn(manifest), columns: {} }), files }),
    /missing columns/,
  );
  layoutIn(manifest).columns.zones[0][1] = "INT64";
  const invalid = await createClient(config, { manifest, files });
  await assert.rejects(invalid.zones.all(), /incompatible columns/);
});

test("reject a thenable search name and retry failed reads", async () => {
  const { plan, layoutOf } = await import("static-db-builder");
  const only = { byName: indexes.byName };
  const target = parquetTarget(destination);
  const manifest = manifestOf({
    ...layoutOf(plan(only), "r1", target, () => 1),
    columns: { byName: [] },
  });
  let tries = 0;
  const files = async () => {
    if (!tries++) throw Error("offline");
    return null;
  };
  const db = await createClient({ indexes: only, destination }, { manifest, files });
  await assert.rejects(db.byName("q"), /offline/);
  assert.deepEqual(await db.byName("q"), []);
  assert.equal(tries, 2);
  const invalid = { then: indexes.byName };
  await assert.rejects(
    createClient(
      { indexes: invalid, destination },
      {
        manifest: manifestOf({
          ...layoutOf(plan(invalid), "r1", target, () => 1),
          columns: { then: [] },
        }),
        files,
      },
    ),
    /reserved client member/,
  );
});
