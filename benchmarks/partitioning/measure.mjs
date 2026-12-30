import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chunks, experiment } from "./layouts.mjs";

const setting = Number(process.argv[2]) || process.argv[2];
const dataset = process.argv[3];
const smoke = dataset === "smoke";
const replication = dataset && dataset !== "smoke";
const external = dataset === "postal" || dataset === "airports";
if (replication) assert.ok(external || dataset === "control" || dataset === "prose");
const proposal = ["minimax", "windows", "dedicated", "combined"].includes(setting)
  ? await import("./research/builder.mjs") : undefined;
const verify = proposal ? proposal.install(setting) : experiment(setting);
const { buildProject } = await import("static-db-builder/build");
const { createClient } = await import("static-db-builder/client");
const { contains } = await import("static-db-builder/engine/parquet");
const { local } = await import("static-db-builder/host/local");
const { csv } = await import("static-db-builder/source/csv");

const letters = dataset === "postal" ? /^\p{L}+$/u : /^[a-z]+$/;
function sample(lines, size) {
  const df = new Map();
  for (const line of lines) {
    const words = new Set();
    for (let i = 0; i <= line.length - size; i++) {
      const word = line.slice(i, i + size);
      if (letters.test(word) && !/[\uD800-\uDFFF]/.test(word)) words.add(word);
    }
    for (const word of words) df.set(word, (df.get(word) ?? 0) + 1);
  }
  const ranked = [...df.keys()].sort((a, b) => df.get(b) - df.get(a) || (a < b ? -1 : 1));
  const last = process.argv[5] === "explore" && size === 2 ? Math.min(450, ranked.length) : 450;
  const ranks = process.argv[5] === "validate" ? [4, 8, 20, 60, 180, 350] :
    dataset === "prose" ? [2, 5, 15, 45, 150, last] : [1, 3, 10, 30, 100, 300];
  assert.ok(ranked.length >= ranks.at(-1));
  return ranks.map(rank => ranked[rank - 1]);
}

function query(lines, term) {
  const ids = word => lines.flatMap((s, i) => s.includes(word) ? [i + 1] : []);
  const lists = [term.slice(0, 2), term.slice(-2)].sort().map(ids);
  const candidates = lists.sort((a, b) => a.length - b.length)[0];
  return { term, expected: ids(term), candidates };
}

async function measure(root, search, size, { term, expected, candidates }, limit, read) {
  let active = 0, rounds = 0, bytes = 0, reads = 0, posting = 0;
  const start = performance.now();
  const db = await createClient(search, {
    async files(path) {
      if (active++ === 0) rounds++;
      const data = read ? await read(path) : await readFile(join(root, "public", path));
      active--;
      reads++;
      bytes += data.length;
      if (path.includes("/rare/")) posting += data.length;
      return Uint8Array.from(data).buffer;
    },
  });
  const ids = [], pages = [];
  let cursor;
  const df = candidates.length;
  do {
    const page = await db.items.find.page(term, { limit, cursor });
    const ms = performance.now() - start;
    ids.push(...page.rows.map(row => row.id));
    assert.equal(page.hasMore, ids.length < expected.length);
    assert.equal(Boolean(page.nextCursor), page.hasMore);
    assert.ok(page.rows.length > 0 && page.rows.length <= limit);
    cursor = page.nextCursor;
    const stop = cursor ? candidates.indexOf(expected[ids.length]) + 1 : df;
    assert.ok(stop > 0);
    pages.push({ bytes, reads, rounds, ms, fraction: proposal ? proposal.prefix(df, stop, size) / Math.ceil(df / size) :
      chunks(size, stop, df) / chunks(size, df, df) });
  } while (cursor);
  assert.deepEqual(ids, expected, term);
  assert.ok(posting > 0);
  return { term, limit, df, matches: ids.length, posting, pages };
}

const tools = replication ? await import("./replicate.mjs") : undefined;
const titles = external ? await tools.sampleTitles(dataset, process.argv[4]) :
  dataset === "prose" ? (await readFile(process.argv[4], "utf8")).split("\n")
    .map(s => s.trim()).filter(s => /[a-z]{2}/i.test(s)).slice(0, 4096) :
  smoke ? (await import("../synthetic.mjs")).default()[0].titles :
  (await readFile("node_modules/typescript/lib/lib.dom.d.ts", "utf8")).split("\n")
    .map(s => s.trim()).filter(s => /^[ -~]+$/.test(s) && /[a-z]{2}/i.test(s)).slice(0, 4096);
if (!smoke && !external) assert.equal(titles.length, 4096);
const lines = titles.map(t => t.normalize("NFKC").toLowerCase());
const terms = smoke ? ["co", "rar"] : [...sample(lines, 2), ...sample(lines, 3)];
const queries = terms.map(t => query(lines, t));
const root = await mkdtemp(join(tmpdir(), "sdb-cuts-"));
try {
  await mkdir(join(root, "node_modules"));
  await symlink(resolve("."), join(root, "node_modules/static-db-builder"), "junction");
  const file = join(root, "items.csv");
  const data = "id,title\n" + titles.map((t, i) => [i + 1, '"' + t.replaceAll('"', '""') + '"'].join(",")).join("\n") + "\n";
  await writeFile(file, data);
  const folder = join(root, "public/sdb");
  const output = join(root, "sdb.generated.ts");
  const postingRows = proposal ? "auto" : ["token", "variable"].includes(setting) ? 32 : setting;
  const start = performance.now();
  await buildProject({
    source: csv({ items: file }, { snapshotDir: join(root, "cache") }),
    host: local(folder), output,
    indexes: { items: { find: contains("title", {
      ...(setting === "omitted" ? {} : { postingRows }),
      order: ["id"], normalize: ["nfkc", "lowercase"],
    }) } },
  });
  const buildMs = performance.now() - start;
  const files = (await readdir(folder, { recursive: true, withFileTypes: true })).filter(f => f.isFile());
  let indexBytes = 0;
  for (const f of files) indexBytes += (await stat(join(f.parentPath, f.name))).size;
  const manifest = await readFile(join(folder, "manifest.json"));
  const [chosen] = Object.values(JSON.parse(manifest).engines.parquet.metadata.postingRows ?? {});
  if (postingRows === "auto") assert.ok(chosen > 0);
  const { search } = await import(pathToFileURL(output).href);
  verify();
  const results = [];
  for (const limit of [20, 50]) for (const q of queries)
    results.push(await measure(root, search, chosen ?? setting, q, limit));
  const server = replication ? await tools.replicate(root, files, results, queries,
    (q, limit, read) => measure(root, search, chosen ?? setting, q, limit, read)) : undefined;
  console.log(JSON.stringify({ dataset, server, setting, chosen, fit: proposal?.fit, sha256: createHash("sha256").update(data).digest("hex"),
    buildMs, files: files.length, indexBytes, manifestBytes: manifest.length,
    rssKiB: process.resourceUsage().maxRSS, results }));
} finally {
  await rm(root, { recursive: true, force: true });
}
