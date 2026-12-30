import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import { contains, exact, inverted, prefix, enginePlugin as parquetPlugin } from "static-db-builder/engine/parquet";
import { enginePlugin as sstablePlugin, exact as exactSorted } from "static-db-builder/engine/sstable";
import { local } from "static-db-builder/host/local";
import { parquet } from "static-db-builder/source/parquet";
import { choose, printed, runWorkload, summarize, unmet } from "../dist/cli/optimize.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const pool = [parquetPlugin, sstablePlugin];

async function setup(t, rows = 40000) {
  const dir = await mkdtemp(join(tmpdir(), "sdb optimize-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    await db.run(
      `copy (select 'k' || lpad(i::varchar, 6, '0') as id, md5(i::varchar) as name, repeat(md5((i * 3)::varchar), 4) as note from range(${rows}) t(i)) to '${join(dir, "items.parquet")}' (format parquet)`,
    );
  } finally {
    db.closeSync();
    instance.closeSync();
  }
  const config = (indexes, host = local(join(dir, "out/sdb"), { versioned: true })) => ({
    source: parquet(join(dir, "items.parquet")),
    indexes,
    host: { ...host, directory: join(dir, "out/sdb") },
    output: join(dir, "sdb.generated.ts"),
  });
  return { dir, config };
}

const ids = ["k000007", "k012345", "k039999", "missing"];
const open = { queries: ids, run: async (db, id) => (await db.items.byId(id)).map((row) => row.id) };
const suggest = {
  queries: ["a1", "ff0"],
  run: async (db, q) => (await db.items.suggest(q)).map((row) => row.id).sort(),
};

test("the numbers weigh operations by share and charge only what exceeds the free amount", () => {
  const workload = {
    operations: { a: { run() {}, queries: [1], share: 3 }, b: { run() {}, queries: [1] } },
    usage: { searchesPerMonth: 1000, updatesPerMonth: 10, versionsKept: 2 },
    prices: { read: 0.01, write: 0.1, storedByte: 0.001, free: { reads: 500, writes: 20 } },
  };
  const sample = (wait, bytes, trips, reads, compute = wait / 10) => ({ wait, bytes, trips, reads, compute });
  const { metrics, operations } = summarize(
    workload,
    { a: [sample(10, 100, 1, 1), sample(30, 300, 1, 1)], b: [sample(100, 1000, 3, 5)] },
    { count: 7, bytes: 5000 },
  );
  assert.deepEqual(operations.a, { wait: 20, bytes: 200, trips: 1 });
  assert.deepEqual(metrics, {
    // The wait for the host plus the time the search code ran.
    response: 44,
    compute: 4,
    wait: 40,
    maxWait: 100,
    bytes: 400,
    maxBytes: 1000,
    trips: 1.5,
    reads: 2,
    files: 7,
    size: 5000,
    requests: 2000,
    writes: 70,
    // 1,500 reads, 50 writes and 10,000 bytes are charged.
    cost: 30,
  });
  assert.equal(summarize({ operations: workload.operations }, { a: [], b: [] }, { count: 1, bytes: 1 }).metrics.cost, undefined);
});

test("settings that change an answer, fail or miss a requirement are never chosen", () => {
  const candidates = [
    { name: "current", metrics: { wait: 50, files: 10 } },
    { name: "wrong", metrics: { wait: 1, files: 1 }, changed: 2 },
    { name: "broken", metrics: { wait: 1, files: 1 }, failed: 1 },
    { name: "unbuilt", error: "too many files" },
    { name: "many", metrics: { wait: 20, files: 40 } },
    { name: "few", metrics: { wait: 30, files: 12 } },
    { name: "same", metrics: { wait: 50, files: 10 } },
  ];
  assert.equal(choose(candidates, { minimize: "wait" }), "many");
  assert.equal(choose(candidates, { minimize: "wait", require: { files: 20 } }), "few");
  assert.equal(choose(candidates, { minimize: "files" }), "current");
  // A gain below 2% keeps the current settings.
  const close = [candidates[0], { name: "close", metrics: { wait: 49.5, files: 10 } }];
  assert.equal(choose(close, { minimize: "wait" }), "current");
  assert.equal(choose(candidates, { minimize: "wait", require: { wait: 10 } }), null);
  assert.deepEqual(unmet(candidates, candidates[1], { minimize: "wait" }), [
    "2 queries return other results",
  ]);
  assert.deepEqual(unmet(candidates, candidates[4], { minimize: "wait", require: { files: "current" } }), [
    "files is 40, needs <= 10",
  ]);
});

test("frequent updates on a host that charges for writes move an exact search to one sorted file", async (t) => {
  const { config } = await setup(t);
  const report = await runWorkload(
    config({ items: { byId: exact("id") } }),
    {
      operations: { open },
      usage: { updatesPerMonth: 30 },
      prices: { write: 0.001 },
      pick: { minimize: "cost" },
    },
    "writes",
    pool,
  );
  const [base, ...others] = report.candidates;
  assert.equal(base.name, "current");
  // The first round halves and doubles the partitions that the rules chose.
  const buckets = Number(others[0].name.split("-")[1]) * 2;
  assert.ok(buckets >= 2 && buckets < base.metrics.files);
  assert.deepEqual(
    others.slice(0, 3).map(({ name }) => name),
    [`items.byId-${buckets / 2}`, `items.byId-${buckets * 2}`, "items.byId-sstable"],
  );
  // Every candidate returns what the current settings return.
  for (const candidate of others.filter((c) => !c.error))
    assert.deepEqual([candidate.changed, candidate.failed, candidate.answers], [0, 0, base.answers]);
  const sstable = others[2];
  assert.equal(report.picked, "items.byId-sstable");
  assert.ok(sstable.metrics.files < base.metrics.files / 4);
  assert.equal(sstable.metrics.writes, sstable.metrics.files * 30);
  assert.deepEqual(sstable.edits, [
    {
      path: "indexes.items.byId",
      before: 'exact("id")',
      after: 'exact("id")',
      imports: 'import { exact } from "static-db-builder/engine/sstable"',
    },
  ]);
  const text = printed(report);
  assert.match(text, /\* items.byId-sstable has the lowest cost, with the same results for every query/);
  assert.match(text, /\+ import \{ exact \} from "static-db-builder\/engine\/sstable"/);

  // Without a price for writes, the wait decides, and a new client reads one file less with Parquet.
  const waits = await runWorkload(config({ items: { byId: exact("id") } }), { operations: { open } }, "wait", pool);
  assert.notEqual(waits.picked, "items.byId-sstable");
});

test("a host without byte ranges gets no alternative that needs them", async (t) => {
  const { dir, config } = await setup(t, 5000);
  const report = await runWorkload(
    config({ items: { byId: exact("id") } }, local(join(dir, "out/sdb"))),
    { operations: { open } },
    "bundled",
    pool,
  );
  assert.ok(report.candidates.every(({ name }) => !name.endsWith("-sstable")));
});

test("the share of each operation decides whether the file list of a prefix search is paged", async (t) => {
  const { config } = await setup(t);
  const indexes = { items: { byId: exact("id"), suggest: prefix("name") } };
  const run = (shares, bytesPerSecond) =>
    runWorkload(
      config(indexes),
      {
        operations: { open: { ...open, share: shares[0] }, suggest: { ...suggest, share: shares[1] } },
        network: { latencyMs: 30, bytesPerSecond },
      },
      "shares",
      pool,
    );
  // Slow enough that the bytes of the file list matter.
  const mostlyOpen = await run([50, 1], 200_000);
  const paged = mostlyOpen.candidates.find(({ name }) => name === "items.suggest-paged");
  assert.ok(paged, mostlyOpen.candidates.map(({ name }) => name).join());
  assert.equal(paged.changed, 0);
  assert.ok(paged.operations.open.bytes < mostlyOpen.candidates[0].operations.open.bytes);
  assert.ok(paged.operations.suggest.trips > mostlyOpen.candidates[0].operations.suggest.trips);
  const picked = mostlyOpen.candidates.find(({ name }) => name === mostlyOpen.picked);
  assert.ok(picked.edits.some(({ path }) => path === "indexes.items.suggest"), mostlyOpen.picked);
  // When nearly every operation is a prefix search on a fast network, the extra round trip costs
  // more than the bytes it saves.
  const mostlySuggest = await run([1, 50], 1e9);
  const kept = mostlySuggest.candidates.find(({ name }) => name === mostlySuggest.picked);
  assert.ok(kept.edits.every(({ path }) => path !== "indexes.items.suggest"), mostlySuggest.picked);
  assert.deepEqual(paged.edits, [
    { path: "indexes.items.suggest", before: 'prefix("name")', after: 'prefix("name", { layout: { fileList: "paged" } })', imports: null },
  ]);
});

test("an alternative that returns other rows is reported and not chosen", async (t) => {
  const { config } = await setup(t);
  const wrong = {
    name: "wrong",
    compile: parquetPlugin.compile,
    alternatives: () => [
      { name: "other-column", about: "looks up another column", searches: { items: { byId: exact("name") } } },
    ],
  };
  const report = await runWorkload(config({ items: { byId: exact("id") } }), { operations: { open } }, "wrong", [wrong]);
  const other = report.candidates.find(({ name }) => name === "other-column");
  assert.equal(other.changed, 3);
  assert.notEqual(report.picked, "other-column");
  assert.match(printed(report), /other-column: looks up another column\. Not chosen: 3 queries return other results/);
});

test("sdb optimize reads workloads/<name>.workload.ts and saves a result without times", async (t) => {
  const { dir } = await setup(t, 5000);
  for (const name of ["node_modules", "workloads"]) await mkdir(join(dir, name));
  await symlink(root, join(dir, "node_modules/static-db-builder"));
  await writeFile(join(dir, "package.json"), '{"type":"module"}');
  await writeFile(
    join(dir, "sdb.config.ts"),
    `import { parquet } from "static-db-builder/source/parquet";
     import { exact } from "static-db-builder/engine/parquet";
     export default { source: parquet("./items.parquet"), indexes: { items: { byId: exact("id") } } };`,
  );
  await writeFile(
    join(dir, "workloads/app.workload.ts"),
    `import { defineWorkload } from "static-db-builder/config";
     export default defineWorkload({ operations: { open: {
       queries: ${JSON.stringify(ids)},
       run: async (db, id) => (await db.items.byId(id)).map((row) => row.id) } },
       pick: { minimize: "files", require: { bytes: 1e9 } } });`,
  );
  const run = (...args) =>
    spawnSync(process.execPath, [join(root, "dist/cli/main.js"), "optimize", ...args], { cwd: dir, encoding: "utf8" });
  const first = run("--save");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /lowest files where bytes <= 1000000000/);
  const saved = await readFile(join(dir, "workloads/app.result.json"), "utf8");
  assert.equal(run("app", "--save").status, 0);
  assert.equal(await readFile(join(dir, "workloads/app.result.json"), "utf8"), saved);
  assert.match(run("none").stderr, /Unknown workload none\. Found: app/);
  await writeFile(
    join(dir, "workloads/app.workload.ts"),
    `export default { operations: { open: { queries: [1], run() { return [] } } }, pick: { minimize: "cost" } };`,
  );
  assert.match(run().stderr, /pick uses cost, which needs prices/);
  for (const [body, error] of [
    ["usage: { searchPerMonth: 5 }", /usage: unknown setting searchPerMonth\. Use one of: searchesPerMonth/],
    ["prices: { free: { read: 1 } }", /prices\.free: unknown setting read\. Use one of: reads/],
    ["operations: { open: { queries: [1], run() {}, shares: 2 } }", /operations\.open: unknown setting shares/],
  ]) {
    await writeFile(
      join(dir, "workloads/app.workload.ts"),
      `export default { operations: { open: { queries: [1], run() { return [] } } }, ${body} };`,
    );
    assert.match(run().stderr, error);
  }
});

test("an inverted search is offered with its rows read ahead, with the same results in fewer round trips", async (t) => {
  const { config } = await setup(t, 5000);
  const text = {
    queries: ["a1b2", "ff00", "zz"],
    run: async (db, q) =>
      (await db.items.text.matches(await db.items.text.terms(q))).map((hit) => hit.row.id).sort(),
  };
  const run = async () => {
    const lines = [];
    const write = process.stderr.write;
    process.stderr.write = (line) => lines.push(String(line));
    try {
      const report = await runWorkload(
        config({ items: { text: inverted("name", { document: "id" }) } }),
        { operations: { text }, pick: { minimize: "trips" } },
        "text",
        pool,
      );
      return { report, lines: lines.join("") };
    } finally {
      process.stderr.write = write;
    }
  };
  const { report, lines } = await run();
  // The files are the same, so only the settings in sdb.config.ts are built.
  assert.match(lines, /text: building current\n/);
  assert.match(lines, /text: measuring items.text-ahead\n/);
  assert.doesNotMatch(lines, /building items.text-ahead/);
  // A build of its own gives the same numbers.
  const { enginePlugin } = await import("../dist/plugins/engine/parquet/plugin.js");
  const { alternatives } = enginePlugin;
  enginePlugin.alternatives = (input) => alternatives(input).map(({ sameFiles: _, ...rest }) => rest);
  t.after(() => (enginePlugin.alternatives = alternatives));
  const rebuilt = await run();
  assert.match(rebuilt.lines, /building items.text-ahead/);
  const numbers = ({ candidates }) =>
    candidates.map(({ name, metrics: { response: _, compute: __, ...rest }, answers, changed }) => ({ name, rest, answers, changed }));
  assert.deepEqual(numbers(report), numbers(rebuilt.report));
  const [now, ahead] = ["current", "items.text-ahead"].map((name) => report.candidates.find((c) => c.name === name));
  assert.equal(ahead.changed, 0);
  assert.ok(ahead.metrics.trips < now.metrics.trips, `${ahead.metrics.trips} < ${now.metrics.trips}`);
  assert.equal(report.picked, "items.text-ahead");
  assert.ok(now.metrics.response >= now.metrics.wait);
  assert.match(printed(report), /access: \{[^}]*readAhead: true/);
});

test("the file list of a prefix search is offered the other way from what the rules chose", () => {
  const offered = (pages) =>
    parquetPlugin
      .alternatives({
        searches: { items: { suggest: prefix("name") } },
        built: {
          directoryCosts: { "items.suggest": { wholeBytes: 1, splitBytes: 1, candidatePages: 9, chosen: { pages } } },
        },
        host: { range: true, maxFiles: 1e9, maxFile: 1e9 },
      })
      .map(({ name, searches }) => [name, searches.items.suggest.layout.fileList]);
  assert.deepEqual(offered(1), [["items.suggest-paged", "paged"]]);
  assert.deepEqual(offered(9), [["items.suggest-whole", "whole"]]);
});

test("an alternative changes the search that owns the file, whatever the searches are called", () => {
  // A search can have a name that looks like the files of another one.
  const searches = {
    items: {
      a: inverted("name", { filterBy: "area" }),
      a_terms: inverted("name", { document: "id", normalize: [] }),
      b: inverted("name", { tokenize: "trigram", order: ["id"] }),
      b_trigram: exactSorted("id"),
    },
  };
  const offered = parquetPlugin.alternatives({
    searches,
    built: { hashBuckets: { "items.a.nfkc_lowercase.terms": 4, "items.a.nfkc_lowercase.rare": 8, "items.a_terms.terms": 4, "items.b.trigram_nfkc_lowercase.rare": 4 } },
    host: { range: true, maxFiles: 1e9, maxFile: 1e9 },
  });
  const changes = Object.fromEntries(
    offered.filter(({ name }) => /-\d+$/.test(name)).map(({ name, of, searches: { items } }) => {
      const [[id, setting]] = Object.entries(items);
      assert.equal(of, "indexes.items." + id);
      return [name, setting.code.text];
    }),
  );
  assert.deepEqual(changes, {
    "items.a.nfkc_lowercase.terms-2": 'inverted("name", { filterBy: "area", layout: { dictionary: { buckets: 2 } } })',
    "items.a.nfkc_lowercase.terms-8": 'inverted("name", { filterBy: "area", layout: { dictionary: { buckets: 8 } } })',
    "items.a.nfkc_lowercase.rare-4": 'inverted("name", { filterBy: "area", layout: { postings: { buckets: 4 } } })',
    "items.a.nfkc_lowercase.rare-16": 'inverted("name", { filterBy: "area", layout: { postings: { buckets: 16 } } })',
    "items.a_terms.terms-2": 'inverted("name", { document: "id", normalize: [], layout: { dictionary: { buckets: 2 } } })',
    "items.a_terms.terms-8": 'inverted("name", { document: "id", normalize: [], layout: { dictionary: { buckets: 8 } } })',
    "items.b.trigram_nfkc_lowercase.rare-2": 'inverted("name", { tokenize: "trigram", order: ["id"], layout: { postings: { buckets: 2 } } })',
    "items.b.trigram_nfkc_lowercase.rare-8": 'inverted("name", { tokenize: "trigram", order: ["id"], layout: { postings: { buckets: 8 } } })',
  });
});

test("optimize measures batch sizes for an automatic substring search", async (t) => {
  const { config } = await setup(t, 1024);
  const report = await runWorkload(
    config({ items: { find: contains("id", { postingRows: "auto", order: ["id"] }) } }),
    {
      operations: {
        page: {
          queries: ["k0"],
          run: async (db, q) => (await db.items.find.page(q, { limit: 20 })).rows.map((r) => r.id),
        },
      },
      pick: { minimize: "bytes" },
    },
    "page",
    pool,
  );
  // The page has more matches than its limit, so batches below the automatic size read less.
  for (const rows of [64, 128]) {
    const trial = report.candidates.find((c) => c.name === "items.find-postingRows-" + rows);
    assert.equal(trial.changed, 0, trial.error);
    assert.equal(trial.failed, 0);
    assert.ok(trial.metrics.bytes < report.candidates[0].metrics.bytes);
  }
  assert.match(printed(report), /postingRows: /);
});

test("batch alternatives preserve options and skip unsupported searches", () => {
  const offered = parquetPlugin.alternatives({
    searches: { items: {
      paged: contains("name", { postingRows: 17, filterBy: "area", order: ["id"] }),
      projected: contains("name", { select: ["id"] }),
      documents: contains("name", { document: "id" }),
    } },
  });
  assert.deepEqual(offered.map(({ searches }) => {
    const { postingRows, filterBy, order } = searches.items.paged;
    return [postingRows, filterBy, order];
  }), [[8, "area", ["id"]], [34, "area", ["id"]]]);
});

test("unbatched substring searches start with the default trials", () => {
  const offered = parquetPlugin.alternatives({
    searches: { items: { find: contains("name", { order: ["id"] }) } },
  });
  assert.deepEqual(offered.map(c => c.searches.items.find.postingRows), [128, 512]);
});
