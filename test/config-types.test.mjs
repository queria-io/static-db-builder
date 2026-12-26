import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Editors use the same language service. These files exist in memory only.
const path = (name) => fileURLToPath(new URL("virtual/" + name, import.meta.url));
const config = path("sdb.config.ts");
const rows = `export type Rows = { items: { id: number; title: string; category: string } };`;

function open(indexes, { generated = rows, type = "<Rows>", rest = "" } = {}) {
  const files = new Map([
    [
      config,
      `import { defineBenchmark, defineConfig, type EnginePlugin } from "static-db-builder/config";
import { csv } from "static-db-builder/source/csv";
import { all, contains, exact, inverted, prefix } from "static-db-builder/engine/parquet";
import { pagefind } from "static-db-builder/engine/pagefind";
import { japanese } from "static-db-builder/engine/pagefind/japanese";
import type { Rows } from "./src/sdb.generated.ts";
declare const plugin: EnginePlugin;
export default defineConfig${type}({ source: csv("./items.csv"), indexes: { ${indexes} } });
${rest}`,
    ],
  ]);
  if (generated) files.set(path("src/sdb.generated.ts"), generated);
  const read = (name) => files.get(name) ?? ts.sys.readFile(name);
  const service = ts.createLanguageService({
    getScriptFileNames: () => [config],
    getScriptVersion: () => "1",
    getScriptSnapshot(name) {
      const text = read(name);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => fileURLToPath(new URL("..", import.meta.url)),
    getCompilationSettings: () => ({
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      allowImportingTsExtensions: true,
    }),
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    fileExists: (name) => files.has(name) || ts.sys.fileExists(name),
    readFile: read,
    directoryExists: (name) =>
      files.keys().some((f) => f.startsWith(name)) || ts.sys.directoryExists(name),
    getDirectories: ts.sys.getDirectories,
    readDirectory: ts.sys.readDirectory,
  });
  const text = files.get(config);
  return {
    errors: () =>
      service
        .getSemanticDiagnostics(config)
        .map((d) => [
          text.slice(d.start, d.start + d.length),
          ts.flattenDiagnosticMessageText(d.messageText, "\n"),
        ]),
    /** Names offered at the end of the given text. */
    complete: (before) =>
      service
        .getCompletionsAtPosition(config, text.lastIndexOf(before) + before.length, {})
        ?.entries.map(({ name }) => name)
        .sort(),
  };
}

const valid = `items: {
  byId: exact("id", { order: ["length(title)"] }),
  suggest: prefix("title"),
  search: contains("title", { filterBy: "category", document: "id" }),
  ids: contains("title", { select: ["id", "category"] }),
  terms: inverted("title", { filterBy: "category", tokenize: "trigram", access: { termsPerQuery: 4 } }),
  list: all(),
  words: pagefind({ fields: ["title", "category"], select: ["id"], filterBy: ["category"], language: "ja" }),
  kana: pagefind({ fields: ["title"], select: ["id"], language: japanese({ aliases: { a: ["b"] } }) }),
  custom: { plugin },
}`;

test("editors complete table and column names in the config", () => {
  const editor = open(valid);
  assert.deepEqual(editor.errors(), []);
  for (const before of [
    'exact("',
    'prefix("',
    'contains("',
    'filterBy: "',
    'document: "',
    'fields: ["',
    'fields: ["title", "',
    'select: ["',
    'filterBy: ["',
  ])
    assert.deepEqual(editor.complete(before), ["category", "id", "title"], before);
  assert.deepEqual(open("").complete("indexes: { "), ["items"]);
});

test("editors mark a column missing from the generated file and say how to refresh it", () => {
  for (const [search, wrong] of [
    ['exact("nme")', '"nme"'],
    ['prefix("nme")', '"nme"'],
    ['contains("title", { filterBy: "nme" })', "filterBy"],
    ['pagefind({ fields: ["title", "nme"], select: ["id"], language: "ja" })', '"nme"'],
  ]) {
    const errors = open(`items: { a: ${search} }`).errors();
    assert.equal(errors.length, 1, search);
    assert.equal(errors[0][0], wrong);
    assert.match(errors[0][1], /"nme".* is not assignable to .*RunSdbBuild/);
  }
  assert.equal(open('other: { a: exact("id") }').errors()[0][0], "other");
});

test("only the import is marked before the first build, and Rows is optional", () => {
  const before = open(valid, { generated: "" }).errors();
  assert.equal(before.length, 1);
  assert.match(before[0][1], /Cannot find module '.\/src\/sdb.generated.ts'/);
  assert.deepEqual(open('any: { a: exact("x") }', { type: "" }).errors(), []);
});

test("a benchmark checks column names of candidates and the names of metrics", () => {
  const bench = (search, pick) =>
    open(valid, {
      rest: `export const b = defineBenchmark<Rows>({
        search: async (db, q) => (await db.items.search(q)).map((row: Rows["items"]) => row.id),
        cases: [{ query: "a", expected: [1] }],
        candidates: { other: { items: { search: ${search} } } },
        pick: ${pick},
      });`,
    }).errors();
  const pick = '{ require: { correct: "current" }, minimize: "bytes" }';
  assert.deepEqual(bench('prefix("title")', pick), []);
  assert.equal(bench('prefix("ttle")', pick)[0][0], '"ttle"');
  assert.equal(bench('prefix("title")', '{ minimize: "speed" }')[0][0], "minimize");
  assert.equal(bench('prefix("title")', "{}").length, 1);
});
