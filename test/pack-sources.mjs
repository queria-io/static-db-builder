// After npm ci and npm run build, run node test/pack-sources.mjs.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build as bundle } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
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
  );
  await write("items.csv", "id,title\nc,Other\nb,Alpine\na,Alpha\n");
  // A bundler must accept a project without the packages that only other sources need.
  await write(
    "bundle.ts",
    `export { defineConfig } from "static-db-builder/config";
     export { csv } from "static-db-builder/source/csv";`,
  );
  await bundle({
    absWorkingDir: cwd,
    entryPoints: ["bundle.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
  });
  // Entries that a Worker or a browser reads with must not bring in DuckDB.
  await write(
    "reader.ts",
    `export * as root from "static-db-builder";
     export * as client from "static-db-builder/client";
     export * as parquet from "static-db-builder/engine/parquet/client";
     export * as internals from "static-db-builder/engine/parquet/internals";
     export * as sstable from "static-db-builder/engine/sstable/client";
     export * as pmtiles from "static-db-builder/engine/pmtiles/client";
     export * as vector from "static-db-builder/engine/vector/client";
     export * as zarr from "static-db-builder/engine/zarr/client";
     export * as sqlite from "static-db-builder/engine/sqlite/client";
     export * as pagefind from "static-db-builder/engine/pagefind/client";`,
  );
  for (const conditions of [["workerd", "worker", "browser"], ["browser"]]) {
    const { metafile } = await bundle({
      absWorkingDir: cwd,
      entryPoints: ["reader.ts"],
      bundle: true,
      platform: "neutral",
      mainFields: ["module", "main"],
      conditions,
      // An optional peer: apps that use the sqlite engine install it themselves.
      external: ["@journeyapps/wa-sqlite", "@journeyapps/wa-sqlite/*"],
      format: "esm",
      write: false,
      metafile: true,
    });
    const built = Object.keys(metafile.inputs).filter((file) => file.includes("@duckdb"));
    if (built.length) throw Error(`${conditions[0]} bundle includes ${built.join(", ")}`);
    console.log(conditions[0], "bundle has no DuckDB");
  }
  // A function on a server is bundled as docs/guides/apps.md says, and runs without DuckDB.
  await bundle({
    absWorkingDir: cwd,
    entryPoints: ["reader.ts"],
    bundle: true,
    platform: "node",
    external: ["@duckdb/*", "pagefind", "@journeyapps/wa-sqlite", "@journeyapps/wa-sqlite/*"],
    format: "esm",
    outfile: join(cwd, "function.mjs"),
  });
  run(process.execPath, "function.mjs");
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
    import config from "./sdb.config.ts";
    assert.throws(() => import.meta.resolve("@queria-io/fdl"), { code: "ERR_MODULE_NOT_FOUND" });
    const db = await createClient(config, {
      files: async path => Uint8Array.from(await readFile(config.outDir + "/" + path)).buffer,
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
      import { exact, prefix, parquet as engine } from "static-db-builder/engine/parquet/client";
      import { table, text } from "static-db-builder";
      import { ${kind} } from "static-db-builder/source/${kind}";
      import { workersAssets } from "static-db-builder/host/workers-assets";
      const items = table({ id: text(), title: text() });
      export default {
        source: ${kind}("./items.${kind}"),
        indexes: { items: engine(items,{ byId: exact(items.id), suggest: prefix(items.title) }) },
        destination: { host: workersAssets(), path: "data", manifest: "manifest.json", pin: { bundled: true } },
        outDir: "./out-${kind}",
      };
    `,
    );
    run(join(cwd, "node_modules/.bin/sdb"), "build");
    run(process.execPath, "verify.mjs");
    console.log(kind, "exact and prefix passed");
  }
} finally {
  await rm(cwd, { recursive: true, force: true });
}
