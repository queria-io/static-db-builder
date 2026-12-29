import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const src = join(root, "src");
const { imports, name: self } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));

/** core, cli, plugins/<role>/<name> and so on. Files directly in src are entries. */
const areaOf = (file) => {
  const parts = relative(src, file).split(sep);
  if (parts.length === 1) return "entry";
  return parts[0] === "plugins" ? parts.slice(0, 3).join("/") : parts[0];
};
/** What each area may import besides itself. Areas not listed here fail the test. */
const allowed = (area) =>
  area.startsWith("plugins/")
    ? ["core"]
    : {
        core: [],
        incremental: ["core", "plugins/engine/parquet", "plugins/source/files", "plugins/host/local"],
        cli: ["core", "entry"],
        entry: ["core", "plugins/engine/parquet", "plugins/engine/sstable", "plugins/host/local"],
        preset: [
          "core",
          "plugins/engine/parquet",
          "plugins/host/object-storage",
          "plugins/source/files",
        ],
      }[area];

/** Imports in the file that break the rules. Covers import types and import() too. */
function broken(file, text) {
  const area = areaOf(file);
  const rules = allowed(area);
  assert.ok(rules, `Decide what src/${area} may import in ${import.meta.filename}`);
  return ts.preProcessFile(text, true, true).importedFiles.flatMap(({ fileName }) => {
    // The package name resolves to its own entries, whatever folder the import is in.
    if (fileName === self || fileName.startsWith(self + "/"))
      return [`${relative(src, file)} imports ${fileName}`];
    const path = fileName.startsWith("#")
      ? join(root, imports[fileName].types.replace("dist", "src"))
      : fileName.startsWith(".") && join(dirname(file), fileName);
    if (!path) return [];
    const to = areaOf(path);
    return to === area || rules.includes(to) ? [] : [`${relative(src, file)} imports ${fileName}`];
  });
}

test("source folders import only what they may depend on", async () => {
  const names = (await readdir(src, { recursive: true })).filter((name) => name.endsWith(".ts"));
  const problems = await Promise.all(
    names.map(async (name) => broken(join(src, name), await readFile(join(src, name), "utf8"))),
  );
  assert.deepEqual(problems.flat(), []);
  assert.deepEqual(names.filter((name) => !name.includes(sep)).sort(), [
    "build.ts",
    "client.ts",
    "parquet-internals.ts",
    "project.ts",
    "search.ts",
  ]);
});

test("a build inside node_modules resolves every # import to its source", () => {
  const { paths } = ts.readConfigFile(join(root, "tsconfig.build.json"), ts.sys.readFile).config.compilerOptions;
  const sources = Object.entries(imports).map(([name, { types }]) => [
    name,
    [types.replace("dist", "src").replace(".d.ts", ".ts")],
  ]);
  assert.deepEqual(paths, Object.fromEntries(sources));
});

test("the check finds imports in the wrong direction", () => {
  const find = (file, text) => broken(join(src, file), text).length;
  assert.equal(find("incremental/a.ts", 'import "../cli/main.js";'), 1);
  assert.equal(find("core/a.ts", 'import { b } from "../plugins/engine/parquet/b.js";'), 1);
  assert.equal(find("core/a.ts", 'type B = import("../plugins/engine/parquet/b.js").B;'), 1);
  assert.equal(find("core/a.ts", 'export * from "../search.js";'), 1);
  assert.equal(find("plugins/engine/pagefind/a.ts", 'await import("../parquet/b.js");'), 1);
  assert.equal(find("plugins/engine/pagefind/a.ts", 'await import("#sdb-inverted-build");'), 1);
  assert.equal(find("plugins/source/a/b.ts", 'import "../../engine/parquet/b.js";'), 1);
  assert.equal(find("core/a.ts", 'await import("static-db-builder/engine/parquet");'), 1);
  assert.equal(find("plugins/engine/pagefind/a.ts", 'import { b } from "../../../core/b.js";'), 0);
});

test("the main entries expose no parts of the Parquet engine", async () => {
  const names = async (entry) => Object.keys(await import(entry)).sort();
  assert.deepEqual(await names("static-db-builder"), [
    "bigint",
    "boolean",
    "bytes",
    "date",
    "integer",
    "list",
    "nullable",
    "real",
    "struct",
    "table",
    "text",
    "timestamp",
  ]);
  assert.deepEqual(await names("static-db-builder/client"), [
    "SdbError",
    "createClient",
    "loadManifest",
  ]);
  assert.deepEqual(await names("static-db-builder/build"), [
    "buildProject",
    "describeSource",
    "httpPublished",
  ]);
  await assert.rejects(import("static-db-builder/reader"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
});
