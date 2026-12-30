import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "static-db-builder/client";
import { layoutIn } from "./manifest.mjs";
import { decodeEmpty, encodeEmpty } from "../dist/core/empty.js";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the list of empty files keeps every file number", () => {
  for (const total of [1, 7, 8, 9, 64, 1000]) {
    const exists = new Set(Array.from({ length: total }, (_, i) => i).filter((i) => i % 3 === 1));
    const isEmpty = decodeEmpty(encodeEmpty(total, exists), total);
    for (let i = 0; i < total; i++) assert.equal(isEmpty(i), !exists.has(i));
  }
  assert.throws(() => decodeEmpty(encodeEmpty(8, new Set()), 9), /invalid list/);
});

test("a search never takes a lost file for no rows", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "sdb-missing-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "node_modules"));
  await symlink(root, join(cwd, "node_modules/static-db-builder"));
  await writeFile(join(cwd, "package.json"), '{"type":"module"}');
  // Frequent words are split by zone, and most of them have rows in a few zones only.
  const rows = Array.from({ length: 3000 }, (_, i) => {
    const zone = i % 3 ? "z" + (i % 8) : "z0";
    return `k${i % 40},${zone === "z0" ? "alpha" : "omega"} ${(i * 7919) % 99991},${zone}`;
  });
  const area = (w) =>
    JSON.stringify({
      type: "Polygon",
      coordinates: [[[w, 35], [w + 0.05, 35], [w + 0.05, 35.05], [w, 35.05], [w, 35]]],
    }).replaceAll('"', '""');
  await writeFile(join(cwd, "items.csv"), "id,title,zone\n" + rows.join("\n") + "\n");
  await writeFile(
    join(cwd, "areas.csv"),
    `name,geometry\nwest,"${area(139)}"\neast,"${area(139.05)}"\n`,
  );
  await writeFile(
    join(cwd, "sdb.config.ts"),
    `import { csv } from "static-db-builder/source/csv";
    import { contains, covers, exact, prefix, query } from "static-db-builder/engine/parquet";
    export default {
      source: csv({ items: "./items.csv", areas: "./areas.csv" }),
      indexes: {
        items: {
          byId: exact("id", { layout: { buckets: 64 } }),
          suggest: prefix("title"),
          search: contains("title", { filterBy: "zone", document: "id" }),
          query: query(),
        },
        areas: { at: covers("geometry", { layout: { buckets: 16 } }) },
      },
      limits: { maxReadBytes: 8192 },
    };`,
  );
  const built = spawnSync(process.execPath, [join(root, "dist/cli/main.js"), "build"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(built.status, 0, built.stderr);
  const store = new Map();
  const folder = join(cwd, "public");
  for (const file of await readdir(folder, { recursive: true, withFileTypes: true }))
    if (file.isFile()) {
      const path = join(file.parentPath, file.name);
      store.set(path.slice(folder.length + 1), new Uint8Array(await readFile(path)).buffer);
    }
  const layout = layoutIn(JSON.parse(await readFile(join(folder, "sdb/manifest.json"), "utf8")));
  // The cases below need empty files in all three kinds of tables.
  const empty = Object.keys(layout.empty);
  assert.ok(empty.includes("items.byId") && empty.includes("areas.at"));
  assert.ok(empty.some((key) => key.startsWith("items.search.nfkc_lowercase.hot/")), empty.join());

  const { search } = await import(pathToFileURL(join(cwd, "src/sdb.generated.ts")).href);
  const searches = {
    ...Object.fromEntries(
      Array.from({ length: 45 }, (_, i) => ["id " + i, (db) => db.items.byId("k" + i)]),
    ),
    prefix: (db) => db.items.suggest("alpha 1"),
    ...Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [
        "zone " + i,
        (db) => db.items.search("a ", { where: { zone: "z" + i } }),
      ]),
    ),
    words: (db) => db.items.search("omega"),
    none: (db) => db.items.search("nothing"),
    query: (db) => db.items.query({ where: { zone: "z1" } }),
    ...Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [
        "at " + i,
        (db) => db.areas.at({ latitude: 35.02, longitude: 138.985 + i * 0.01 }),
      ]),
    ),
  };
  async function answers(lost, instead = null) {
    const asked = [];
    const files = async (path) => {
      asked.push(path);
      return path === lost ? instead : (store.get(path) ?? null);
    };
    const found = {};
    for (const [name, run] of Object.entries(searches)) {
      // A new client has nothing in memory.
      const db = await createClient(search, { files }).catch((error) => ({ error }));
      found[name] = db.error ?? (await run(db).catch((error) => error));
    }
    return { found, asked };
  }
  const { found: expected, asked } = await answers();
  for (const [name, answer] of Object.entries(expected))
    assert.ok(Array.isArray(answer), `${name}: ${answer}`);
  assert.equal(expected["id 41"].length, 0);
  assert.equal(expected["at 0"].length, 0);
  assert.equal(expected["at 3"].length, 1);
  // A file that no row belongs to is not requested at all.
  assert.deepEqual(asked.filter((path) => !store.has(path)), []);

  const used = [...new Set(asked)];
  assert.ok(used.some((path) => path.includes("areas/at/")));
  assert.ok(used.some((path) => path.includes("items/search/nfkc_lowercase/hot/")));
  // Lose one file at a time.
  for (const lost of used) {
    const { found } = await answers(lost);
    let errors = 0;
    for (const [name, answer] of Object.entries(found)) {
      if (answer instanceof Error) {
        errors++;
        assert.match(answer.message, /missing/i);
      } else assert.deepEqual(answer, expected[name], `${name} without ${lost}`);
    }
    assert.ok(errors, "no search noticed that " + lost + " is lost");
  }
  // Some servers answer with a page instead of 404.
  const page = new TextEncoder().encode("<!doctype html><title>Home</title>".padEnd(4096)).buffer;
  for (const lost of used) {
    const { found } = await answers(lost, page);
    const errors = Object.values(found).filter((answer) => answer instanceof Error);
    assert.ok(errors.length, "no search noticed the page at " + lost);
    for (const error of errors) assert.equal(error.code, "SDB_READ_FAILED", `${lost}: ${error}`);
  }
});
