import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const temporary = async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "sdb-init-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return cwd;
};
const sdb = (cwd, ...args) =>
  spawnSync(process.execPath, [join(root, "dist/cli/main.js"), ...args], { cwd, encoding: "utf8" });

test("sdb init makes a project that builds and answers", async (t) => {
  const cwd = await temporary(t);
  const made = sdb(cwd, "init", "Art Search");
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stdout, /  cd "Art Search"\n  npm install\n  npm run dev\n$/);
  const project = join(cwd, "Art Search");
  const { name, dependencies } = JSON.parse(await readFile(join(project, "package.json"), "utf8"));
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  assert.deepEqual([name, dependencies["static-db-builder"]], ["art-search", `^${version}`]);
  const files = await readdir(project);
  assert(files.includes(".gitignore") && !files.includes("gitignore"));

  await mkdir(join(project, "node_modules"));
  await symlink(root, join(project, "node_modules/static-db-builder"), "junction");
  const built = sdb(project, "build");
  assert.equal(built.status, 0, built.stderr);
  await writeFile(
    join(project, "try.ts"),
    `import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"
const files = (path: string) => readFile("public/" + path).then((data) => new Uint8Array(data).buffer, () => null)
const db = await createClient(search, { files })
console.log((await db.artworks.search("lamp", { where: { department: "Painting & Sculpture" } }))[0].title)`,
  );
  const answered = spawnSync(process.execPath, ["try.ts"], { cwd: project, encoding: "utf8" });
  assert.equal(answered.stdout, "Cat Lamp\n", answered.stderr);
});

test("sdb init keeps the files of a folder that is not empty", async (t) => {
  const cwd = await temporary(t);
  await mkdir(join(cwd, ".git"));
  assert.equal(sdb(cwd, "init", ".").status, 0);
  await writeFile(join(cwd, "artworks.csv"), "mine");
  const refused = sdb(cwd, "init", ".");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /is not empty\. Give the name of a new folder/);
  assert.equal(await readFile(join(cwd, "artworks.csv"), "utf8"), "mine");
  for (const args of [["init"], ["init", "--yes"], ["init", "a", "b"]])
    assert.match(sdb(cwd, ...args).stderr, /Usage:\n  sdb init <folder>/);
});

test("the tutorial shows the files of the template", async () => {
  const text = (path) => readFile(join(root, path), "utf8");
  const translated = (code) => code.replace(/^ *\/\/.*\n/gm, "");
  for (const file of ["sdb.config.ts", "src/search.ts"])
    for (const page of ["docs/getting-started.md", "docs/ja/getting-started.md"])
      assert(translated(await text(page)).includes(translated(await text(`template/${file}`))), `${page}: ${file}`);
});
