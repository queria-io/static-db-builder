// Builds real indexes with contains() and reads them with its client.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { contains } from "static-db-builder/engine/parquet";
import { local } from "static-db-builder/host/local";
import { csv } from "static-db-builder/source/csv";

const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
const part = (path) => /\/rare\/filters\//.test(path) ? "filters" : /\/rare\//.test(path) ? "postings"
  : /\/terms\//.test(path) ? "dictionary" : "manifest";

export async function workspace(rows) {
  const root = await mkdtemp(join(tmpdir(), "sdb-partition-library-"));
  await mkdir(join(root, "node_modules"));
  await symlink(resolve(import.meta.dirname, "../.."), join(root, "node_modules/static-db-builder"), "junction");
  const categorized = rows.some((row) => row.category !== undefined);
  const file = join(root, "items.csv");
  const more = (rows[0].more ?? []).map((_, i) => "more" + i);
  const data = [["id", "title", ...(categorized ? ["category"] : []), ...more].join(","), ...rows.map((row, i) =>
    [i + 1, quote(row.title), ...(categorized ? [quote(row.category)] : []), ...(row.more ?? []).map(quote)].join(","))].join("\n") + "\n";
  await writeFile(file, data);
  return { root, file, data, categorized, close: () => rm(root, { recursive: true, force: true }) };
}

async function build({ root, file, categorized, maxFiles }, setting) {
  const dir = join(root, String(setting));
  await mkdir(dir);
  const start = performance.now();
  await buildProject({
    source: csv({ items: file }, { snapshotDir: join(dir, "cache") }),
    host: { ...local(join(dir, "public/sdb")), ...(maxFiles && { maxFiles }) },
    output: join(dir, "sdb.generated.ts"),
    indexes: { items: { find: contains("title", {
      ...(setting === "omitted" ? {} : { postingRows: setting }),
      ...(categorized && { filterBy: "category" }),
      order: ["id"], normalize: ["nfkc", "lowercase"],
    }) } },
  });
  return { buildMs: Math.round(performance.now() - start), peakMB: Math.round(process.resourceUsage().maxRSS / 1024) };
}

/**
 * Builds in a process of its own, so that its peak memory belongs to one setting. With `excess`, the
 * process sizes shared files by sizing.mjs.
 */
export async function buildLibrary({ root, file, categorized }, setting, excess, { maxFiles, timeout } = {}) {
  if (excess) await mkdir(root = join(root, "excess-" + JSON.stringify(excess).replace(/\W+/g, "-")), { recursive: true });
  const dir = join(root, String(setting));
  const folder = join(dir, "public/sdb");
  const { stdout } = await promisify(execFile)(process.execPath,
    [...(excess ? ["--import", resolve(import.meta.dirname, "sizing.mjs")] : []),
      import.meta.filename, JSON.stringify({ root, file, categorized, maxFiles }), JSON.stringify(setting)],
    { timeout, env: { ...process.env, SIZING: excess ? JSON.stringify(excess) : "" } });
  const measured = JSON.parse(stdout.trim().split("\n").at(-1));
  const files = (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
  const sizes = await Promise.all(files.map(async (f) => (await stat(f)).size));
  const manifest = JSON.parse(await readFile(join(folder, "manifest.json")));
  const { search } = await import(pathToFileURL(join(dir, "sdb.generated.ts")).href);
  return {
    dir, search, ordered: setting !== "omitted" || !categorized, ...measured, files: files.length, indexBytes: sizes.reduce((a, b) => a + b, 0),
    chosen: Object.values(manifest.engines.parquet.metadata.postingRows ?? {})[0], manifest,
  };
}

/**
 * Follows the pages of one query with a fresh client. Checks every id and its order. `waits` has the
 * sizes of the files that were read together, for each round.
 */
export async function readLibrary({ dir, search, ordered }, query, k, fetchFile = (path) => readFile(join(dir, "public", path))) {
  const waits = [];
  let active = 0;
  const total = { manifest: 0, dictionary: 0, filters: 0, postings: 0, requests: 0 };
  const start = performance.now();
  const db = await createClient(search, {
    async files(path) {
      if (!active++) waits.push([]);
      const round = waits.at(-1);
      const data = await fetchFile(path);
      active--;
      round.push(data.length);
      total[part(path)] += data.length;
      if (part(path) === "postings") total.requests++;
      return Uint8Array.from(data).buffer;
    },
  });
  const ready = performance.now();
  const ids = [];
  const pages = [];
  let cursor;
  do {
    const page = await db.items.find.page(query.text, {
      limit: k, cursor, ...(query.category && { where: { category: query.category } }),
    });
    ids.push(...page.rows.map((row) => row.id));
    pages.push({ ...total, waits: waits.map((round) => [...round]), ms: performance.now() - ready, startMs: ready - start });
    cursor = page.nextCursor;
  } while (cursor);
  // Without batches, a table with a filter can return the rows of frequent terms by filter value.
  if (!ordered) ids.sort((a, b) => a - b);
  assert.deepEqual(ids, query.ids ?? [], query.text + " returned different ids or order");
  return pages;
}

if (process.argv[1] === import.meta.filename)
  console.log(JSON.stringify(await build(JSON.parse(process.argv[2]), JSON.parse(process.argv[3]))));
