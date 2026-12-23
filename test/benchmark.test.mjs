import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { choose } from "../dist/benchmark.js";
import { callOf } from "../dist/plugin.js";

const root = fileURLToPath(new URL("..", import.meta.url));

async function project(t, benchmarks) {
  const cwd = await mkdtemp(join(tmpdir(), "sdb benchmark-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const dir of ["node_modules", "benchmarks"]) await mkdir(join(cwd, dir));
  await symlink(root, join(cwd, "node_modules/static-db-builder"));
  const write = (name, body) => writeFile(join(cwd, name), body);
  await write("package.json", '{"type":"module"}');
  await write("items.csv", "id,title,kind\na,river stone,x\nb,river bank,y\nc,<b>hill</b>,x\n");
  await write(
    "sdb.config.ts",
    `import { csv } from "static-db-builder/config";
     import { exact, prefix } from "static-db-builder/parquet";
     export default { source: csv("./items.csv"), indexes: { items: {
       byId: exact("id"), search: prefix("title", { order: ["id"] }) } },
       check: { expect() { throw Error("a benchmark does not run checks"); } } };`,
  );
  for (const [name, body] of Object.entries(benchmarks))
    await write(
      `benchmarks/${name}.bench.ts`,
      `import { defineBenchmark } from "static-db-builder/config";
       import { exact, fullText } from "static-db-builder/parquet";
       import { pagefind } from "static-db-builder/pagefind";
       export default defineBenchmark(${body});`,
    );
  const run = (...args) =>
    spawnSync(process.execPath, [join(root, "dist/cli.js"), "benchmark", ...args], {
      cwd,
      encoding: "utf8",
    });
  const read = (name) => readFile(join(cwd, name), "utf8");
  return { run, read, write };
}

const search = `search: async (db, q) =>
  (await db.items.search(q)).map((hit) => (hit.row ?? hit).id)`;
const cases = `cases: [
  { query: "river", expected: ["b", "a"] },
  { query: "bank", expected: ["b"] },
  { query: "hill", expected: ["c"] },
  { query: "sea", expected: [] },
  { query: "r" },
]`;

test("a benchmark compares candidates with the config and says how to adopt the best", async (t) => {
  const { run, read, write } = await project(t, {
    items: `{ ${search}, ${cases}, candidates: {
      words: { items: { search: pagefind({ fields: ["title"], select: ["id"], language: "en" }) } },
      part: { items: { search: fullText("title", { filterBy: "kind", normalize: undefined }) } },
    }, pick: { require: { correct: "current" }, maximize: "correct" } }`,
  });
  const result = run("--save");
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(await read("benchmarks/items.result.json"));
  const [base, words, part] = report.candidates;
  assert.deepEqual(
    report.candidates.map(({ name, metrics: m }) => [name, m.correct, m.first, m.failed]),
    [
      ["current", 2, 1, 0],
      ["words", 4, 3, 0],
      // One letter is too short for fullText.
      ["part", 4, 3, 1],
    ],
  );
  assert.equal(report.picked, "words");
  assert.equal(base.searches["indexes.items.search"], 'prefix("title", { order: ["id"] })');
  assert.equal(part.searches["indexes.items.search"], 'fullText("title", { filterBy: "kind" })');
  assert.equal(words.searches["indexes.items.byId"], 'exact("id")');
  for (const { metrics } of [base, words]) {
    assert.ok(metrics.bytes > 0 && metrics.reads > 0 && metrics.trips > 0 && metrics.size > 0);
    assert.ok(metrics.nextBytes < metrics.bytes);
  }
  const { stdout } = result;
  assert.match(stdout, /\+ import \{ pagefind \} from "static-db-builder\/pagefind"/);
  assert.match(stdout, /indexes\.items\.search\n- prefix\("title".*\n\+ pagefind\(\{ fields/);
  assert.match(stdout, /part: 1 searches failed, such as: fullText requires/);

  // The page escapes data. Nothing is published, and running again changes nothing.
  const html = await read(".sdb/benchmarks/items.html");
  assert.match(html, /Chosen: words/);
  await assert.rejects(read("public/data/manifest.json"), { code: "ENOENT" });
  await assert.rejects(read("src/sdb.generated.ts"), { code: "ENOENT" });
  const saved = await read("benchmarks/items.result.json");
  assert.equal(run("items", "--save").status, 0);
  assert.equal(await read("benchmarks/items.result.json"), saved);

  await write("items.csv", "id,title,kind\na,river stone,x\n");
  assert.equal(run("--save").status, 0);
  const changed = JSON.parse(await read("benchmarks/items.result.json"));
  assert.notEqual(changed.source, report.source);
  assert.equal(changed.workload, report.workload);
});

test("a benchmark page escapes names, queries and results", async (t) => {
  const { run, read } = await project(t, {
    items: `{
      search: async (db, { q }) => (await db.items.search(q)).map((row) => row.title),
      cases: [{ query: { q: "<b>", note: "</script><script>alert(1)</script>" } }],
      candidates: { "<i>x</i>": { items: { other: exact("title") } } },
    }`,
  });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Add pick to the benchmark/);
  const html = await read(".sdb/benchmarks/items.html");
  assert.doesNotMatch(html, /<b>|<i>x|<script>alert/);
  assert.match(html, /&#60;b&#62;hill/);
  await assert.rejects(read("benchmarks/items.result.json"), { code: "ENOENT" });
});

test("a candidate that does not fit the host is reported, not chosen", async (t) => {
  const { run, write } = await project(t, {
    items: `{ ${search}, ${cases}, candidates: {
      wrong: { items: { search: fullText("title", { filterBy: "missing" }) } },
    }, pick: { minimize: "files" } }`,
  });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /wrong +not built: indexes\.items\.search: unknown column missing/);
  assert.match(result.stdout, /\* The current settings/);
  await write(
    "sdb.config.ts",
    `import { csv } from "static-db-builder/config";
     import { exact } from "static-db-builder/parquet";
     export default { source: csv("./items.csv"), indexes: { items: { byId: exact("no") } } };`,
  );
  assert.match(run().stderr, /sdb\.config\.ts itself does not build: .*unknown column no/);
});

test("the next search that fails does not lower the mean", async (t) => {
  const { run, read } = await project(t, {
    items: `{
      search: async (db, q) => (await db.items.search(q)).map((hit) => (hit.row ?? hit).id),
      cases: ["river", "r", "hill", "h"].map((query) => ({ query })),
      candidates: { part: { items: { search: fullText("title") } } },
      pick: { require: { failed: 2 }, minimize: "nextBytes" },
    }`,
  });
  assert.equal(run("--save").status, 0);
  const { candidates, picked } = JSON.parse(await read("benchmarks/items.result.json"));
  // Every search that follows a successful one is too short for fullText.
  assert.equal(candidates[1].metrics.failed, 2);
  assert.equal(candidates[1].metrics.nextBytes, undefined);
  assert.equal(picked, "current");
});

test("a plugin without code still says what to change, and numbers match BIGINT", async (t) => {
  const { run, read, write } = await project(t, {});
  await write(
    "mini.ts",
    `import { exact } from "static-db-builder/parquet";
     // The same plugin and searches, without the code of the call.
     export const mini = (order) => ({ ...exact("title", { order }), code: undefined });`,
  );
  await write("items.csv", "id,title,kind\n1,river,x\n2,hill,y\n");
  await write(
    "sdb.config.ts",
    `import { csv } from "static-db-builder/config";
     import { mini } from "./mini.ts";
     export default { source: csv("./items.csv", { types: { id: "BIGINT" } }),
       indexes: { items: { search: mini(["id"]) } } };`,
  );
  await write(
    "benchmarks/a.bench.ts",
    `import { mini } from "../mini.ts";
     export default {
       search: async (db, q) => (await db.items.search(q)).map((row) => row.id),
       cases: [{ query: "river", expected: [1] }],
       candidates: { other: { items: { search: mini(["title"]) } } },
       pick: { require: { correct: 1 }, maximize: "correct" },
     };`,
  );
  const { stdout, stderr } = run();
  assert.match(stdout, /other +1\/1/, stderr);
  const html = await read(".sdb/benchmarks/a.html");
  assert.match(html, /\+ parquet\(\.\.\.\) \/\/ copy it from the benchmark file/);
});

test("the code of a call is exact or missing", () => {
  const text = (...args) => callOf("m", "f", ...args)?.text;
  assert.equal(
    text("a", { n: 1n, "b-c": [true, null], d: undefined }),
    'f("a", { n: 1n, "b-c": [true, null] })',
  );
  assert.equal(text({}, "x", {}), 'f({}, "x")');
  for (const value of [() => 1, NaN, new Date(), new Set(), { f() {} }])
    assert.equal(text(value), undefined);
});

test("a search that reads a value the candidate does not return counts as failed", async (t) => {
  const { run } = await project(t, {
    items: `{
      search: async (db, q) => (await db.items.search(q)).map((row) => row.id),
      cases: [{ query: "river", expected: ["a"] }],
      candidates: { part: { items: { search: fullText("title") } } },
    }`,
  });
  assert.match(run().stdout, /part: 1 searches failed, such as: search returned undefined/);
});

test("mistakes in a benchmark say what to change", async (t) => {
  const candidates = `candidates: { x: { items: { search: exact("title") } } }`;
  const { run, write } = await project(t, {});
  assert.match(run().stderr, /No benchmarks\. Write benchmarks\/<name>\.bench\.ts/);
  for (const [body, error] of [
    [`{ ${cases}, ${candidates} }`, /search must be a function/],
    [`{ ${search}, cases: [], ${candidates} }`, /cases needs at least one/],
    [`{ ${search}, ${cases}, candidates: {} }`, /candidates needs at least one/],
    [`{ ${search}, ${cases}, candidates: { current: {} } }`, /rename the candidate "current"/],
    [`{ ${search}, ${cases}, ${candidates}, picks: 1 }`, /unknown setting picks\. Use one of/],
    [`{ ${search}, ${cases}, ${candidates}, pick: {} }`, /either minimize or maximize/],
    [`{ ${search}, ${cases}, ${candidates}, pick: { minimize: "speed" } }`, /unknown metric speed/],
    [
      `{ ${search}, cases: [{ query: "a" }], ${candidates}, pick: { maximize: "correct" } }`,
      /no case/,
    ],
    [`{ search: () => 1, ${cases}, ${candidates} }`, /search must return an array/],
    [`{ ${search}, ${cases}, candidates: { x: { items: { search: 1 } } } }`, /x: indexes\.items/],
  ]) {
    await write(
      "benchmarks/a.bench.ts",
      `import { exact } from "static-db-builder/parquet"; export default ${body};`,
    );
    const { status, stderr } = run();
    assert.equal(status, 1);
    assert.match(stderr, error, body);
  }
  assert.match(run("b").stderr, /Unknown benchmark b\. Found: a/);
  assert.match(run("--fast").stderr, /Usage/);
});

test("the choice follows the rule and keeps the current settings on a tie", () => {
  const list = (...rows) =>
    rows.map(([name, correct, bytes, failed = 0]) => ({
      name,
      metrics: { correct, bytes, failed },
    }));
  const all = list(["a", 5, 10], ["current", 4, 20], ["b", 3, 1], ["c", 9, 2, 1]);
  const require = { correct: "current" };
  assert.equal(choose(all, { require, minimize: "bytes" }), "a");
  assert.equal(choose(all, { minimize: "bytes" }), "b");
  assert.equal(choose(all, { require: { failed: 1 }, maximize: "correct" }), "c");
  assert.equal(choose(all, { require: { correct: 10 }, minimize: "bytes" }), null);
  assert.equal(choose(list(["a", 1, 5], ["current", 1, 5]), { minimize: "bytes" }), "current");
});
