import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";

test("sdb build uses the current project's config and preserves output on failed checks", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "sdb cli-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  const input = await DuckDBInstance.create(join(cwd, "input.db"));
  const db = await input.connect();
  await db.run("create table items as select 'A' as label");
  db.closeSync();
  input.closeSync();
  const config = (type, compare = false) =>
    writeFile(
      join(cwd, "sdb.config.ts"),
      `
    import { exact } from "${import.meta.resolve("static-db-builder/engine/parquet/client")}"
    import { workersAssets } from "${import.meta.resolve("static-db-builder/host/workers-assets")}"
    export default {
      source: { catalog: "input.db", version: "local" },
      schema: "main", table: "items", outDir: "out",
      indexes: { labels: exact("label", { rows: 1, order: [], key: q => q, accept: () => true }) },
      destination: { host: workersAssets(), pin: { bundled: true }, path: "data", manifest: "index.json" },
      columns: { labels: [["label", "${type}", "UTF8", "OPTIONAL"]] },
      check: ${compare ? `{ compare: { reference: false, inputs: ["queries.jsonl"], answer: async () => true } }` : "false"},
    }`,
    );
  await config("BYTE_ARRAY");
  assert.notEqual(run("build", "--unknown").status, 0);
  const help = run("--help");
  assert.deepEqual([help.status, help.stderr], [0, ""]);
  assert.match(help.stdout, /^Usage:\n  sdb build/);
  const helpOfBuild = run("build", "--help");
  assert.deepEqual([helpOfBuild.status, helpOfBuild.stderr], [0, ""]);
  assert.match(helpOfBuild.stdout, /^Usage:\n  sdb build [^\n]+\n$/);
  for (const [args, message] of [
    [["biuld"], /^Error: Unknown command biuld\n\nUsage:\n  sdb build/],
    [["biuld", "--help"], /^Error: Unknown command biuld\n/],
    [["build", "--verbose"], /^Error: sdb build cannot be called with --verbose\n\nUsage:\n  sdb build [^\n]+\n$/],
    [["versions"], /^Error: sdb versions needs a command\n/],
    [["versions", "lst"], /^Error: Unknown command versions lst\n/],
    [["versions", "deploy", "4ca14d35"], /^Error: 4ca14d35 is not the ID of a version\. sdb versions list /],
    [["versions", "deploy"], /^Error: sdb versions deploy needs more arguments\n/],
    [[], /^Usage:\n  sdb build/],
  ]) {
    const wrong = run(...args);
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, message);
  }
  const version = run("--version");
  assert.equal(version.status, 0);
  const manifestOfPackage = await readFile(new URL("../package.json", import.meta.url), "utf8");
  assert.equal(version.stdout.trim(), JSON.parse(manifestOfPackage).version);
  const built = run("build");
  assert.equal(built.status, 0, built.stderr);
  assert.match(built.stdout, /files, \d+ bytes/);
  const manifest = join(cwd, "out/data/index.json");
  const previous = await readFile(manifest);
  assert.notEqual(run("generate").status, 0);
  assert.notEqual(run("generate", "--check").status, 0);
  await assert.rejects(readFile(join(cwd, "sdb.generated.ts")), { code: "ENOENT" });
  assert.notEqual(run("check").status, 0);
  await config("BYTE_ARRAY", true);
  await writeFile(join(cwd, "queries.jsonl"), '"A"');
  const inputBytes = await readFile(join(cwd, "input.db"));
  await rm(join(cwd, "input.db"));
  const replay = run("check");
  assert.equal(replay.status, 0, replay.stderr);
  assert.match(replay.stdout, /SDB search checked 1/);
  assert.deepEqual(await readFile(manifest), previous);
  await writeFile(join(cwd, "input.db"), inputBytes);
  await config("INT32");
  const failed = run("build");
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /incompatible columns/);
  assert.deepEqual(await readFile(manifest), previous);
});

test("sdb runs configs that declare several plugins in code, and keeps the cause of an error", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "sdb cli-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));
  const run = () => spawnSync(process.execPath, [cli, "build"], { cwd, encoding: "utf8" });
  const write = (name, body) => writeFile(join(cwd, name), body);
  const from = (path) => JSON.stringify(import.meta.resolve("static-db-builder" + path));
  await write("items.csv", "id,title\n1,apple\n");
  await write(
    "sdb.config.ts",
    `import { table, text } from ${from("")};
     import { exact, parquet } from ${from("/engine/parquet/client")};
     import { pagefind } from ${from("/engine/pagefind/client")};
     import { csv } from ${from("/source/csv")};
     import { workersAssets } from ${from("/host/workers-assets")};
     const items = table({ id: text(), title: text() });
     export default {
       source: csv("./items.csv"), table: "items", outDir: "out",
       indexes: { items: [
         parquet(items, { byId: exact(items.id) }),
         pagefind(items, { fields: [items.title], select: [items.id], language: "en" }),
       ] },
       destination: { host: workersAssets(), pin: { bundled: true }, path: "data", manifest: "index.json" },
     };`,
  );
  const built = run();
  assert.equal(built.status, 0, built.stderr);
  await write(
    "sdb.config.ts",
    `throw new TypeError("fetch failed", { cause: Error("bad port") });`,
  );
  assert.match(run().stderr, /TypeError: fetch failed[^]*cause[^]*bad port/);
});
