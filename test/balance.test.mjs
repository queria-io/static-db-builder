import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { contains } from "static-db-builder/engine/parquet";
import { local } from "static-db-builder/host/local";
import { csv } from "static-db-builder/source/csv";
import { batchRows, fit, shareLists } from "../dist/plugins/engine/parquet/planner/balance.js";

const fitted = { header: 800, row: 20 };
const least = (bytes) => 2 ** Math.ceil(Math.log2(Math.max(1, bytes / 8192)));

function random(seed) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

test("two samples give the fixed part and the size of a row", async () => {
  const sample = (total) => async (rows) => {
    const n = Math.min(rows, total);
    return { bytes: 800 + 20 * n, rows: n };
  };
  assert.deepEqual(await fit(sample(1000)), fitted);
  assert.deepEqual(await fit(sample(100)), fitted);
  assert.equal(await fit(sample(64)), undefined);
});

test("batches lie between the best size for bytes and the best size for time", () => {
  assert.equal(batchRows(fitted, 1e6), 512);
  assert.equal(batchRows({ header: 4400, row: 90 }, 1e6), 256);
  // The read limit wins.
  assert.equal(batchRows(fitted, 3000), 64);
  assert.equal(batchRows(fitted, 100), 1);
});

test("a shared file reads and stores at most 1 + √2 times what its rows need", () => {
  const next = random(5);
  for (let round = 0; round < 200; round++) {
    const lists = Array.from({ length: 1 + Math.floor(next() * 400) }, () => [Math.ceil(1 / next()), 1]);
    const { files, own } = shareLists(lists, fitted, 512, 1e9, least);
    const shared = lists.map(([n]) => n).filter((n) => n <= own);
    const rows = shared.reduce((a, b) => a + b, 0);
    const limit = 1 + Math.SQRT2 + 1e-9;
    // The mean read of a list over all ways to hash the others.
    for (const n of shared)
      assert.ok(fitted.header + fitted.row * (n + (rows - n) / files) <= limit * (fitted.header + fitted.row * n));
    if (files > 1) assert.ok(files * fitted.header + rows * fitted.row <= limit * rows * fitted.row);
  }
});

test("a plan stays within its files, also when long lists alone exceed them", () => {
  const next = random(9);
  for (let round = 0; round < 500; round++) {
    const lists = Array.from({ length: 1 + Math.floor(next() * 300) }, () => [Math.ceil(5 / next()), 1 + Math.floor(next() * 3)]);
    const slots = 1 + Math.floor(next() * 300);
    const { files, own, total, ideal } = shareLists(lists, fitted, 256, slots, least);
    assert.ok(files >= 1 && files <= slots && total <= slots);
    assert.ok(own >= 1 && own <= 256);
    if (ideal <= slots) assert.equal(total, ideal);
  }
  // Four batches of one list do not fit into two files.
  assert.deepEqual(shareLists([[1000, 1]], fitted, 256, 2, least), { files: 1, own: 256, ideal: 5, total: 2 });
});

async function build(t, titles, { postingRows = "auto", maxFiles = 5000, maxFile, wide = 0, payload } = {}) {
  const root = await mkdtemp(join(tmpdir(), "sdb-balance-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "node_modules"));
  await symlink(fileURLToPath(new URL("..", import.meta.url)), join(root, "node_modules/static-db-builder"));
  const file = join(root, "items.csv");
  const more = Array.from({ length: wide }, (_, i) => "extra" + i);
  await writeFile(file, [["id", "title", ...more].join(","), ...titles.map((title, i) =>
    [i + 1, title, ...more.map((name) => payload ? payload(i) : name + "-" + ((i * 7919) % 10007))].join(","))].join("\n") + "\n");
  const output = join(root, "sdb.generated.ts");
  const folder = join(root, "public/sdb");
  await buildProject({
    source: csv({ items: file }, { snapshotDir: join(root, "cache") }),
    host: { ...local(folder), maxFiles, ...(maxFile && { maxFile }) },
    output,
    indexes: { items: { find: contains("title", { postingRows, order: ["id"] }) } },
  });
  const { metadata } = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8")).engines.parquet;
  const { search } = await import(pathToFileURL(output).href);
  const files = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).length;
  const buckets = Object.fromEntries(Object.entries(metadata.tables).map(([name, table]) => [name.split(".").at(-1), table.buckets]));
  /** All pages of a text with a new client, and the paths that were read. */
  async function pages(text) {
    const paths = [];
    const db = await createClient(search, {
      async files(path) {
        paths.push(path);
        return new Uint8Array(await readFile(join(root, "public", path))).buffer;
      },
    });
    const ids = [];
    let cursor;
    do {
      const page = await db.items.find.page(text, { limit: 20, cursor });
      ids.push(...page.rows.map((row) => row.id));
      cursor = page.nextCursor;
    } while (cursor);
    const count = (part) => paths.filter((path) => path.includes(part)).length;
    return { ids, dictionary: count("/terms/"), postings: count("/rare/") };
  }
  return { files, buckets, batch: Object.values(metadata.postingRows ?? {})[0], pages };
}

function words(count, seed = 3) {
  const next = random(seed);
  const letters = Array.from("abcdefghijklmnopqrstuvwxyzабвгдежзиклмнопрстуфхцчшщыэюя0123456789");
  return Array.from({ length: count }, () => Array.from({ length: 3 }, () =>
    Array.from({ length: 5 }, () => letters[Math.floor(letters.length * next() ** 1.5)]).join("")).join(" "));
}
const scan = (titles, text) => titles.flatMap((title, i) => (title.includes(text) ? [i + 1] : []));

test("a search reads at most six dictionary files and finds the same rows", async (t) => {
  const titles = words(6000);
  const { buckets, pages } = await build(t, titles);
  assert.ok(buckets.terms > 6);
  let limited = 0;
  for (const text of [...titles.slice(0, 12), "a", "ab", "aba", "ba", titles[5] + "x"].filter((s) => s.length > 1)) {
    const { ids, dictionary } = await pages(text);
    assert.deepEqual(ids, scan(titles, text), text);
    assert.ok(dictionary <= 6);
    limited += dictionary === 6;
  }
  assert.ok(limited > 5);
  // A chosen batch size keeps the earlier files and looks up every term.
  assert.ok((await build(t, titles, { postingRows: 512 })).buckets.terms < buckets.terms);
});

test("a search reads the other dictionary files when the first six have only common terms", async (t) => {
  const common = "the quick brown fox jumps ";
  const titles = words(6000).map((title) => common + title);
  const { buckets, batch, pages } = await build(t, titles);
  assert.ok(buckets.terms > 6 && batch < titles.length);
  let more = 0;
  for (const title of titles.slice(0, 12)) {
    // The last two pairs are rare, and all the others are in every title.
    const text = title.slice(0, common.length + 3);
    const { ids, dictionary, postings } = await pages(text);
    assert.deepEqual(ids, scan(titles, text), text);
    // The rare pair is found, so not every batch of a common one is read.
    assert.ok(postings < Math.ceil(titles.length / batch), String(postings));
    more += dictionary > 6;
  }
  assert.ok(more > 0);
  // Common terms alone cannot be avoided, and the rows are still right.
  assert.deepEqual((await pages(common)).ids, scan(titles, common));
});

test("tight file limits hold for automatic batches", async (t) => {
  const titles = words(3000, 8);
  const free = await build(t, titles);
  for (const maxFiles of [Math.floor(free.files / 2), 40, 8]) {
    const { files, pages } = await build(t, titles, { maxFiles });
    assert.ok(files <= maxFiles, files + " > " + maxFiles);
    for (const text of ["ab", "bac", titles[7]])
      assert.deepEqual((await pages(text)).ids, scan(titles, text), text);
  }
});

test("rows with many columns get batches larger than their fixed part", async (t) => {
  const titles = words(3000, 4);
  const { batch, pages } = await build(t, titles, { wide: 10 });
  assert.ok(batch >= 128, String(batch));
  assert.deepEqual((await pages("ab")).ids, scan(titles, "ab"));
});

test("a fixed number of shared files leaves the other files within the limit", () => {
  const lists = [[10, 50], [100, 20], [600, 3]];
  const free = shareLists(lists, fitted, 256, 1000, least);
  const fixed = shareLists(lists, fitted, 256, 1000, least, 4);
  assert.deepEqual([fixed.files, fixed.own], [4, free.own]);
  assert.ok(shareLists(lists, fitted, 256, 14, least, 4).own > free.own);
});

test("auto respects the host file limit when both probes cover the same wide rows", async (t) => {
  const payload = (i) => Array.from({ length: 16 }, (_, j) =>
    createHash("sha256").update(i + "-" + j).digest("hex")).join("");
  for (const n of [32, 64, 65]) {
    const titles = Array(n).fill("ab");
    const { pages } = await build(t, titles, { wide: 1, payload, maxFile: 16384 });
    assert.deepEqual((await pages("ab")).ids, scan(titles, "ab"));
  }
});
