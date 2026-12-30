import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

// Used by SDB itself. docs/reference/entries.md says that names it does not mention can change.
const internal = {
  "./source/folder": ["tablesIn"],
  "./host/s3": ["openBucket"],
  "./engine/parquet": ["enginePlugin"],
  "./engine/sstable": ["enginePlugin"],
  "./engine/pagefind/client": ["pagefindSearches"],
  "./engine/pmtiles/client": ["Archive", "Layout", "Metadata", "firstRead", "fileOf"],
  "./engine/sstable/client": ["BlockIndex", "RootIndex"],
  "./engine/sqlite/client": ["Layout", "Stored"],
  "./engine/vector/client": ["BlockIndex", "Layout", "Nearest", "nearestRows"],
  "./engine/zarr/client": ["Grid", "Layout"],
};
// japanese() fills it in.
const internalSettings = ["pagefind: tag"];
// The page of this entry says that every name in it can change.
const unstable = "./engine/parquet/internals";

const { exports } = JSON.parse(readFileSync("package.json", "utf8"));
const entries = Object.entries(exports).map(([path, file]) => [
  path,
  resolve((file.types ?? file.default ?? file).replace(/\.js$/, ".d.ts")),
]);
const program = ts.createProgram(
  entries.map(([, file]) => file),
  { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, strict: true, skipLibCheck: true },
);
const checker = program.getTypeChecker();
const own = (symbol) =>
  symbol.declarations?.some((d) => d.getSourceFile().fileName.startsWith(resolve("dist")));

/** Names of the settings in a type, and in the objects inside them. */
function settingsOf(type, node, seen = new Set()) {
  if (seen.has(type) || checker.isArrayType(type) || type.getCallSignatures().length) return [];
  seen.add(type);
  if (type.isUnion()) return type.types.flatMap((part) => settingsOf(part, node, seen));
  return type
    .getProperties()
    .filter(own)
    .flatMap((property) => [
      property.name,
      ...settingsOf(checker.getTypeOfSymbolAtLocation(property, node), node, seen),
    ]);
}

const exported = entries.map(([path, file]) => {
  const source = program.getSourceFile(file);
  const symbols = checker.getExportsOfModule(checker.getSymbolAtLocation(source));
  return { path, source, symbols };
});
const forConfig = /^\.\/(config|source\/\w+|host\/[\w-]+|preset\/[\w-]+|engine\/\w+|engine\/pagefind\/japanese)$/;

for (const [language, folder] of [["English", "docs"], ["Japanese", "docs/ja"]]) {
  const page = (path) => readFileSync(path, "utf8");
  // Only names written as code count, so that a common word in a sentence does not pass.
  const code = globSync(`${folder}/{*,guides/*,reference/*}.md`)
    .flatMap((path) => page(path).match(/```[\s\S]*?```|`[^`\n]+`/g) ?? [])
    .join("\n");
  const described = (name) => new RegExp(`(?<![\\w$])${name}(?![\\w$])`).test(code);

  test(`the ${language} docs list every entry point`, () => {
    const list = page(`${folder}/reference/entries.md`);
    const missing = Object.keys(exports)
      .map((path) => "static-db-builder" + path.slice(1))
      .filter((path) => !list.includes("| `" + path + "` |"));
    assert.deepEqual(missing, [], `Add them to ${folder}/reference/entries.md`);
  });

  test(`the ${language} docs mention every exported name`, () => {
    const missing = exported
      .filter(({ path }) => path !== unstable)
      .flatMap(({ path, symbols }) =>
        symbols
          .map(({ name }) => name)
          .filter((name) => !internal[path]?.includes(name) && !described(name))
          .map((name) => `${path} ${name}`),
      );
    assert.deepEqual(missing, [], `Describe them in ${folder}/reference`);
  });

  test(`the ${language} docs mention every setting`, () => {
    const missing = exported
      .filter(({ path }) => forConfig.test(path))
      .flatMap(({ path, source, symbols }) =>
        symbols.flatMap((symbol) => {
          const target =
            symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
          if (!(target.flags & ts.SymbolFlags.Value) || internal[path]?.includes(symbol.name)) return [];
          return checker
            .getTypeOfSymbolAtLocation(target, source)
            .getCallSignatures()
            .flatMap(({ parameters }) => parameters)
            .flatMap((parameter) =>
              settingsOf(checker.getTypeOfSymbolAtLocation(parameter, source), source),
            )
            .filter((name) => !described(name))
            .map((name) => `${symbol.name}: ${name}`)
            .filter((setting) => !internalSettings.includes(setting));
        }),
      );
    assert.deepEqual([...new Set(missing)], [], `Describe them in ${folder}`);
  });
}

test("the skill for agents points to pages and entry points that exist", () => {
  const skill = readFileSync("skills/static-db-builder/SKILL.md", "utf8");
  const pages = [...skill.matchAll(/`(docs\/[\w/-]+\.md)`/g)].map(([, path]) => path);
  assert.ok(pages.length);
  for (const path of pages) assert.ok(existsSync(path), path);
  for (const [, path] of skill.matchAll(/`static-db-builder(\/[\w/-]+)`/g))
    assert.ok(`.${path}` in exports, path);
});
