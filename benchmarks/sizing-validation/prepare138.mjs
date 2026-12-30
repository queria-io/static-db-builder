// Materialize the exact research snapshot without changing either PR's writer.
import { execFileSync } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const root = resolve(import.meta.dirname, "../..");
const dir = join(root, ".sdb/v138");
const path = join(dir, "benchmarks/partitioning");
await mkdir(path, { recursive: true });
for (const p of ["package.json", "dist", "node_modules", "benchmarks/partitioning/data"])
  await symlink(join(root, p), join(dir, p));
const hash = "f5018a8510bf6ae5982188be9be60b578721eceb";
for (const name of ["library", "datasets", "capped", "sizing", "queries", "index", "model"]) {
  let source = execFileSync("git", ["show", hash + ":benchmarks/partitioning/" + name + ".mjs"],
    { cwd: root, encoding: "utf8" });
  if (name === "library") {
    // Only expose the same optional host limit and build timeout used in #136.
    for (const [before, after] of [
      ["categorized }, setting)", "categorized, maxFiles }, setting)"],
      ['host: local(join(dir, "public/sdb")),', 'host: { ...local(join(dir, "public/sdb")), ...(maxFiles && { maxFiles }) },'],
      ["}, setting, excess) {", "}, setting, excess, { maxFiles, timeout } = {}) {"],
      ["JSON.stringify({ root, file, categorized })", "JSON.stringify({ root, file, categorized, maxFiles })"],
      ["{ env: { ...process.env, SIZING:", "{ timeout, env: { ...process.env, SIZING:"],
    ]) {
      assert.equal(source.split(before).length, 2);
      source = source.replace(before, after);
    }
  }
  await writeFile(join(path, name + ".mjs"), source, { flag: "wx" });
}
