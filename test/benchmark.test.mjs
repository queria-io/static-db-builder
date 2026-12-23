import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { choose, compare } from "../dist/cli/benchmark.js";
import { callOf } from "../dist/core/plugin.js";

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
    `import { csv } from "static-db-builder/source/csv";
     import { exact, prefix } from "static-db-builder/engine/parquet";
     export default { source: csv("./items.csv"), indexes: { items: {
       byId: exact("id"), search: prefix("title", { order: ["id"] }) } },
       check: { expect() { throw Error("a benchmark does not run checks"); } } };`,
  );
  for (const [name, body] of Object.entries(benchmarks))
    await write(
      `benchmarks/${name}.bench.ts`,
      `import { defineBenchmark } from "static-db-builder/config";
       import { exact, contains } from "static-db-builder/engine/parquet";
       import { pagefind } from "static-db-builder/engine/pagefind";
       export default defineBenchmark(${body});`,
    );
  const run = (...args) =>
    spawnSync(process.execPath, [join(root, "dist/cli/main.js"), "benchmark", ...args], {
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
      part: { items: { search: contains("title", { filterBy: "kind", normalize: undefined }) } },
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
      // One letter is too short for contains.
      ["part", 4, 3, 1],
    ],
  );
  assert.equal(report.picked, "words");
  assert.equal(base.searches["indexes.items.search"], 'prefix("title", { order: ["id"] })');
  assert.equal(part.searches["indexes.items.search"], 'contains("title", { filterBy: "kind" })');
  assert.equal(words.searches["indexes.items.byId"], 'exact("id")');
  for (const { metrics } of [base, words]) {
    assert.ok(metrics.bytes > 0 && metrics.reads > 0 && metrics.trips > 0 && metrics.size > 0);
    assert.ok(metrics.nextBytes < metrics.bytes);
  }
  const { stdout } = result;
  assert.match(stdout, /\+ import \{ pagefind \} from "static-db-builder\/engine\/pagefind"/);
  assert.match(stdout, /indexes\.items\.search\n- prefix\("title".*\n\+ pagefind\(\{ fields/);
  assert.match(stdout, /part: 1 cases failed, such as: contains requires/);

  // The page escapes data. Nothing is published, and running again changes nothing.
  const html = await read(".sdb/benchmarks/items.html");
  assert.match(html, /Chosen: words/);
  // Buttons copy only what goes into the config.
  assert.match(html, /data-copy="pagefind\(\{ fields: \[&#34;title&#34;\]/);
  await assert.rejects(read("public/data/manifest.json"), { code: "ENOENT" });
  await assert.rejects(read("src/sdb.generated.ts"), { code: "ENOENT" });
  const saved = await read("benchmarks/items.result.json");
  assert.equal(run("items", "--save").status, 0);
  assert.equal(await read("benchmarks/items.result.json"), saved);
  assert.match(run().stdout, /Same numbers as the saved result/);

  await write("items.csv", "id,title,kind\na,river stone,x\n");
  assert.equal(run("--save").status, 0);
  const changed = JSON.parse(await read("benchmarks/items.result.json"));
  assert.notEqual(changed.candidates[0].answers, base.answers);
  assert.notEqual(changed.source, report.source);
  assert.equal(changed.workload, report.workload);
});

test("a benchmark page escapes names, queries and results", async (t) => {
  const { run, read } = await project(t, {
    items: `{
      search: async (db, { q }) => (await db.items.search(q)).map((row) => row.title),
      cases: [{ query: { q: "<b>", note: "</script><script>alert(1)</script>" } }],
      candidates: { "<i>x</i>": { items: { search: exact("title") } } },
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
      wrong: { items: { search: contains("title", { filterBy: "missing" }) } },
    }, pick: { minimize: "files" } }`,
  });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /wrong +not built: indexes\.items\.search: unknown column missing/);
  assert.match(result.stdout, /\* The current settings/);
  await write(
    "sdb.config.ts",
    `import { csv } from "static-db-builder/source/csv";
     import { exact } from "static-db-builder/engine/parquet";
     export default { source: csv("./items.csv"), indexes: { items: { search: exact("no") } } };`,
  );
  assert.match(run().stderr, /sdb\.config\.ts itself does not build: .*unknown column no/);
});

test("the next search that fails does not lower the mean", async (t) => {
  const { run, read } = await project(t, {
    items: `{
      search: async (db, q) => (await db.items.search(q)).map((hit) => (hit.row ?? hit).id),
      cases: ["river", "r", "hill", "h"].map((query) => ({ query })),
      candidates: { part: { items: { search: contains("title") } } },
      pick: { require: { failed: 2 }, minimize: "nextBytes" },
    }`,
  });
  assert.equal(run("--save").status, 0);
  const { candidates, picked } = JSON.parse(await read("benchmarks/items.result.json"));
  // Every search that follows a successful one is too short for contains.
  assert.equal(candidates[1].metrics.failed, 2);
  assert.equal(candidates[1].metrics.nextBytes, undefined);
  assert.equal(picked, "current");
});

test("a plugin without code still says what to change, and numbers match BIGINT", async (t) => {
  const { run, read, write } = await project(t, {});
  await write(
    "mini.ts",
    `import { exact } from "static-db-builder/engine/parquet";
     // The same plugin and searches, without the code of the call.
     export const mini = (order) => ({ ...exact("title", { order }), code: undefined });`,
  );
  await write("items.csv", "id,title,kind\n1,river,x\n2,hill,y\n");
  await write(
    "sdb.config.ts",
    `import { csv } from "static-db-builder/source/csv";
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

test("a search that fails only after another one counts as failed", async (t) => {
  const { run, read } = await project(t, {
    items: `{
      search: async (db, q) => {
        const used = (globalThis.used ??= new WeakSet());
        const hits = await db.items.search(q);
        if (db.items.search.preload && used.has(db)) throw Error("broken after one search");
        used.add(db);
        return hits.map((hit) => (hit.row ?? hit).id);
      },
      cases: [{ query: "river" }, { query: "hill" }],
      candidates: { part: { items: { search: contains("title") } } },
      pick: { maximize: "size" },
    }`,
  });
  const { stdout } = run("--save");
  const { candidates, picked } = JSON.parse(await read("benchmarks/items.result.json"));
  assert.deepEqual(
    candidates.map(({ metrics }) => metrics.failed),
    [0, 2],
  );
  assert.equal(picked, "current");
  assert.match(stdout, /part: 2 cases failed, such as: broken after one search/);
  assert.match(stdout, /part: not chosen because failed is 2, needs <= 0/);
});

test("a case is tried after another search even when that search fails", async (t) => {
  const { run, read, write } = await project(t, {});
  for (const queries of [
    ["r", "river", "hill"],
    ["hill", "river", "r"],
  ]) {
    // contains rejects "r". Only "river" fails on a client that has searched before.
    await write(
      "benchmarks/a.bench.ts",
      `import { contains } from "static-db-builder/engine/parquet";
       const used = new WeakSet();
       export default {
         search: async (db, q) => {
           const again = used.has(db);
           used.add(db);
           const hits = await db.items.search(q);
           if (db.items.search.preload && again && q === "river") throw Error("broken after one search");
           return hits.map((hit) => (hit.row ?? hit).id);
         },
         cases: ${JSON.stringify(queries.map((query) => ({ query })))},
         candidates: { part: { items: { search: contains("title") } } },
       };`,
    );
    assert.equal(run("--save").status, 0);
    const { candidates } = JSON.parse(await read("benchmarks/a.result.json"));
    assert.deepEqual(
      candidates.map(({ metrics }) => metrics.failed),
      [0, 2],
    );
  }
});

test("every candidate gets the query as written, even if a search changes it", async (t) => {
  const { run, read } = await project(t, {
    items: `{
      search: (db, q) => [q.words.shift()],
      cases: [{ query: { words: ["first", "second", "third"] }, expected: ["first"] }],
      candidates: { part: { items: { search: contains("title") } } },
    }`,
  });
  assert.equal(run("--save").status, 0);
  const { candidates } = JSON.parse(await read("benchmarks/items.result.json"));
  for (const { metrics } of candidates) assert.equal(metrics.correct, 1);
  assert.match(await read(".sdb/benchmarks/items.html"), /first&#34;,&#34;second/);
});

test("match decides what is correct, and regressions count cases that got worse", async (t) => {
  const { run, read, write } = await project(t, {});
  const results = {};
  for (const match of [undefined, "contains", "set", "order"]) {
    // prefix() returns a and b for "river" in this order, and nothing for "bank".
    await write(
      "benchmarks/a.bench.ts",
      `import { contains } from "static-db-builder/engine/parquet";
       export default {
         search: async (db, q) => (await db.items.search(q)).map((hit) => (hit.row ?? hit).id),
         match: ${JSON.stringify(match)},
         cases: [
           { query: "river", expected: ["a"] },
           { query: "river", expected: ["b", "a"] },
           { query: "river", expected: ["a", "b"] },
           { query: "bank", expected: [] },
           { query: "bank", expected: ["b"] },
         ],
         candidates: { part: { items: { search: contains("title") } } },
         pick: { require: { regressions: 0 }, maximize: "correct" },
       };`,
    );
    const { stderr } = run("--save");
    const { candidates, picked } = JSON.parse(await read("benchmarks/a.result.json"));
    assert.equal(picked, "current", stderr);
    results[match] = candidates.map(({ metrics }) => [metrics.correct, metrics.regressions]);
  }
  // "bank" is found by contains only, so one case gets better and another gets worse.
  assert.deepEqual(results, {
    undefined: [
      [4, 0],
      [4, 1],
    ],
    contains: [
      [4, 0],
      [4, 1],
    ],
    set: [
      [3, 0],
      [3, 1],
    ],
    // contains returns b first.
    order: [
      [2, 0],
      [2, 2],
    ],
  });
  const html = await read(".sdb/benchmarks/a.html");
  assert.match(html, /Regressions \(2\)/);
  assert.match(html, /regressions is 2, needs &#60;= 0/);
  assert.match(html, /Expected in this order: b, a/);
});

test("a run shows what changed since the saved result and why", () => {
  const result = (change = {}, metrics = {}) =>
    JSON.stringify({
      sdb: "1",
      source: "s",
      workload: "w",
      candidates: [
        {
          name: "current",
          metrics: { correct: 1, bytes: 2048, ...metrics },
          answers: "x",
          searches: {},
        },
      ],
      ...change,
    });
  assert.deepEqual(compare(result(), result()), { notes: [], changes: [] });
  assert.deepEqual(compare(result(), result({ source: "t" }, { correct: 2, bytes: 1024 })), {
    notes: ["The source data changed."],
    changes: ["current: correct 1 -> 2, bytes 2.0 KiB -> 1.0 KiB"],
  });
  assert.match(compare(result(), result({ workload: "v" })).notes[0], /not comparable/);
  assert.deepEqual(compare(result({ match: "contains" }), result({ match: "set" })).notes, [
    "match changed from contains to set, so correct is not comparable.",
  ]);
  assert.deepEqual(compare(result(), result({}, { bytes: 2050 })).changes, [
    "current: bytes 2,048 B -> 2,050 B",
  ]);
  assert.deepEqual(compare(result(), result({ candidates: [] })).changes, ["current: removed"]);
  assert.match(compare("{", result()).notes[0], /Run with --save to replace it/);
});

test("a search that reads a value the candidate does not return counts as failed", async (t) => {
  const { run } = await project(t, {
    items: `{
      search: async (db, q) => (await db.items.search(q)).map((row) => row.id),
      cases: [{ query: "river", expected: ["a"] }],
      candidates: { part: { items: { search: pagefind({ fields: ["title"], select: ["id"], language: "en" }) } } },
    }`,
  });
  assert.match(run().stdout, /part: 1 cases failed, such as: search returned undefined/);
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
    [
      `{ ${search}, ${cases}, candidates: { x: { items: { serach: exact("title") } } } }`,
      /x: sdb\.config\.ts has no indexes\.items\.serach\. Found: byId, search/,
    ],
    [`{ ${search}, ${cases}, candidates: { x: { item: {} } } }`, /no indexes\.item\. Found: items/],
    [`{ ${search}, ${cases}, ${candidates}, match: "exact" }`, /unknown match exact\. Use one of/],
  ]) {
    await write(
      "benchmarks/a.bench.ts",
      `import { exact } from "static-db-builder/engine/parquet"; export default ${body};`,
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

test("the page and the command list each new import once", async (t) => {
  const { run, read, write } = await project(t, {});
  await write(
    "benchmarks/words.bench.ts",
    `import { defineBenchmark } from "static-db-builder/config";
     import { pagefind } from "static-db-builder/engine/pagefind";
     import { japanese } from "static-db-builder/engine/pagefind/japanese";
     const words = (language) => pagefind({ fields: ["title"], select: ["id"], language });
     export default defineBenchmark({ ${search}, ${cases}, candidates: {
       words: { items: { byId: words("en"), search: words(japanese()) } },
     }, pick: { maximize: "correct" } });`,
  );
  const { status, stdout, stderr } = run();
  assert.equal(status, 0, stderr);
  const html = await read(".sdb/benchmarks/words.html");
  const copied = html.match(/data-copy="(import [^"]*)"/)[1];
  for (const name of ["pagefind", "japanese"]) {
    assert.equal(stdout.split(`+ import { ${name} }`).length, 2, name);
    assert.equal(copied.split(`import { ${name} }`).length, 2, name);
  }
});
