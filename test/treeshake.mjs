import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import assert from "node:assert/strict";
const { build, version } = createRequire(import.meta.url)(process.env.ESBUILD || "esbuild");
const indexes = [
  "byNumber:exact(t.number)",
  "suggest:prefix(t.name)",
  "search:contains(t.name,{document:t.number, filterBy:t.city})",
];
const queries = ["db.people.byNumber(q)", "db.people.suggest(q)", "db.people.search({text:q})"];
const baseline = process.argv.includes("--baseline");
console.log("esbuild", version);
for (const n of [1, 2, 3]) {
  const declarations = indexes.slice(0, n).join(",");
  const methods = queries
    .slice(0, n)
    .map((q) => "await " + (baseline ? q.replace("db.people.", "db.") : q));
  const result = await build({
    stdin: {
      contents: `
import { table, text } from "static-db-builder";
import {${baseline ? "" : "parquet,"}exact,prefix,contains} from "static-db-builder${baseline ? "" : "/engine/parquet/client"}";
import { createClient } from "static-db-builder/client";
import {workersAssets} from "static-db-builder/host/workers-assets";
const destination={host:workersAssets(),path:"data",manifest:"manifest.json",pin:{bundled:true}};
const t=table({number:text(),name:text()${n === 3 ? ",city:text()" : ""}});
export async function run(io,q) {
const db=await createClient({indexes:{${baseline ? declarations : "people:parquet(t,{" + declarations + "})"}},destination},io);
return [${methods}];
}`,
      resolveDir: process.cwd(),
    },
    platform: "browser",
    bundle: true,
    minify: true,
    format: "esm",
    external: ["hyparquet", "hyparquet-compressors"],
    write: false,
    metafile: process.argv.includes("--breakdown"),
  });
  const { text, contents } = result.outputFiles[0];
  console.log(
    n,
    contents.length,
    gzipSync(contents, { level: 9 }).length,
    [...text.matchAll(/expected \w+ table/g)].map((m) => m[0]),
  );
  if (result.metafile) {
    const { inputs } = Object.values(result.metafile.outputs)[0];
    for (const [key, entry] of Object.entries(inputs))
      console.log(key, entry.bytesInOutput);
  }
  assert.equal(text.includes("incompatible engine declaration"), false);
  assert.equal(text.includes("invalid asset path"), false);
  assert.equal(text.includes("expected sorted table"), baseline || n >= 2);
  assert.equal(text.includes("expected filtered table"), baseline || n === 3);
}
