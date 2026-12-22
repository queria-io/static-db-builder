import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build as bundle } from "esbuild";
import config, { search } from "./fixtures/single-config/sdb.config.ts";

test("one config supplies the build with the source and the search declaration", () => {
  process.env.PRIVATE_TOKEN = "token";
  const settings = config();
  assert.equal(settings.indexes, search.indexes);
  assert.equal(settings.destination, search.destination);
  assert.equal(typeof settings.source.snapshot, "function");
});

for (const conditions of [["browser"], ["workerd", "worker", "browser"]]) {
  for (const minify of [false, true]) {
    const name = `an app importing the config bundles only the search (${conditions[0]}, minify ${minify})`;
    test(name, async () => {
      const result = await bundle({
        entryPoints: [fileURLToPath(new URL("./fixtures/single-config/app.ts", import.meta.url))],
        conditions,
        bundle: true,
        format: "esm",
        target: "es2022",
        minify,
        write: false,
      });
      const [{ text }] = result.outputFiles;
      assert.deepEqual(result.warnings, []);
      assert.match(text, /workers-assets/);
      assert.doesNotMatch(text, /private|process\.env|duckdb|node:/i);
    });
  }
}

test("build functions explain why they are missing outside Node.js", async () => {
  const stub = await import("../dist/no-build.js");
  const real = await import("static-db-builder/build");
  assert.deepEqual(Object.keys(stub).sort(), Object.keys(real).sort());
  assert.throws(() => stub.build(), /Build indexes in Node\.js/);
});
