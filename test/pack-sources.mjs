// After npm ci and npm run build, run node test/pack-sources.mjs.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const { peerDependencies } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const cwd = await mkdtemp(join(tmpdir(), "sdb-consumer-"));
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, stdio: "inherit" });
const write = (name, text) => writeFile(join(cwd, name), text);
try {
  const [{ filename }] = JSON.parse(
    execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", cwd], {
      cwd: root,
      encoding: "utf8",
    }),
  );
  await write("package.json", JSON.stringify({ private: true, type: "module" }));
  run(
    "npm",
    "install",
    "--prefer-offline",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "./" + filename,
    "@duckdb/node-api@" + peerDependencies["@duckdb/node-api"],
  );
  await write("items.csv", "id,title\nc,Other\nb,Alpine\na,Alpha\n");
  run(
    process.execPath,
    "--input-type=module",
    "-e",
    `
    import { DuckDBInstance } from "@duckdb/node-api";
    const instance = await DuckDBInstance.create(":memory:");
    const db = await instance.connect();
    await db.run("COPY (SELECT * FROM read_csv('items.csv', all_varchar=true)) TO 'items.parquet' (FORMAT PARQUET)");
    db.closeSync();
    instance.closeSync();
  `,
  );
  await write(
    "verify.mjs",
    `
    import assert from "node:assert/strict";
    import { readFile } from "node:fs/promises";
    import { createClient } from "static-db-builder/client";
    import config, { search } from "./sdb.config.ts";
    assert.throws(() => import.meta.resolve("@queria-io/fdl"), { code: "ERR_MODULE_NOT_FOUND" });
    const db = await createClient(search, {
      files: async path => Uint8Array.from(await readFile(config().outDir + "/" + path)).buffer,
    });
    const a = { id: "a", title: "Alpha" };
    const b = { id: "b", title: "Alpine" };
    assert.deepEqual(await db.items.byId("b"), [b]);
    assert.deepEqual(await db.items.suggest("Al"), [a, b]);
  `,
  );
  for (const kind of ["csv", "parquet"]) {
    await write(
      "sdb.config.ts",
      `
      import { exact, prefix, parquet as engine } from "static-db-builder/parquet";
      import { table, text } from "static-db-builder";
      import { ${kind} } from "static-db-builder/build";
      const items = table({ id: text(), title: text() });
      export const search = {
        indexes: { items: engine(items,{ byId: exact(items.id), suggest: prefix(items.title) }) },
        destination: { host: "workers-assets", path: "data", manifest: "manifest.json", pin: { bundled: true } },
      };
      export default () => ({ ...search, source: ${kind}("./items.${kind}"), outDir: "./out-${kind}" });
    `,
    );
    run(join(cwd, "node_modules/.bin/sdb"), "pull");
    const declaration = await readFile(join(cwd, "sdb.schema.ts"), "utf8");
    if (!declaration.includes("title: nullable(text())")) throw Error("unexpected schema");
    await rm(join(cwd, "sdb.schema.ts"));
    run(join(cwd, "node_modules/.bin/sdb"), "build");
    run(process.execPath, "verify.mjs");
    console.log(kind, "exact and prefix passed");
  }
} finally {
  await rm(cwd, { recursive: true, force: true });
}
