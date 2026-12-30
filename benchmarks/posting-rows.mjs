import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { contains } from "static-db-builder/engine/parquet";
import { local } from "static-db-builder/host/local";
import { csv } from "static-db-builder/source/csv";

const normalize = (value) => value.normalize("NFKC").toLowerCase();
const elapsed = (start) => Math.round((performance.now() - start) * 10) / 10;

async function measure(root, file, setting, queries) {
  const dir = join(root, String(setting));
  const folder = join(dir, "public/sdb");
  const output = join(dir, "sdb.generated.ts");
  await mkdir(dir);
  const options = setting === "omitted" ? {} : { postingRows: setting };
  const start = performance.now();
  await buildProject({
    source: csv({ items: file }, { snapshotDir: join(dir, "cache") }),
    host: local(folder),
    output,
    indexes: { items: { find: contains("title", {
      ...options, order: ["id"], normalize: ["nfkc", "lowercase"],
    }) } },
  });
  const buildMs = elapsed(start);
  const files = (await readdir(folder, { recursive: true, withFileTypes: true })).filter(f => f.isFile());
  let indexBytes = 0;
  for (const f of files) indexBytes += (await stat(join(f.parentPath, f.name))).size;
  const manifest = await readFile(join(folder, "manifest.json"));
  const [chosen] = Object.values(JSON.parse(manifest).engines.parquet.metadata.postingRows ?? {});
  if (setting === "auto") assert.ok(chosen > 0);
  const { search } = await import(pathToFileURL(output).href);
  const results = [];
  for (const { term, expected } of queries) {
    let bytes = 0, reads = 0;
    const begin = performance.now();
    const db = await createClient(search, {
      async files(path) {
        const data = await readFile(join(dir, "public", path));
        bytes += data.length;
        reads++;
        return Uint8Array.from(data).buffer;
      },
    });
    const ids = [];
    let cursor, first;
    do {
      const page = await db.items.find.page(term, { limit: 20, cursor });
      first ??= { bytes, reads, ms: elapsed(begin) };
      ids.push(...page.rows.map(row => row.id));
      assert.ok(ids.length <= expected.length && page.rows.length <= 20);
      assert.equal(page.hasMore, ids.length < expected.length);
      if (page.hasMore) assert.ok(page.nextCursor && page.rows.length);
      cursor = page.nextCursor;
    } while (cursor);
    const full = { bytes, reads, ms: elapsed(begin) };
    assert.deepEqual(ids, expected, term + " returned different IDs or order");
    results.push({ term, matches: ids.length, first, full });
  }
  const total = (phase) => results.reduce((sum, row) => sum + row[phase].bytes, 0);
  return { setting, chosen, buildMs, files: files.length, indexBytes, manifestBytes: manifest.length,
    firstBytes: total("first"), fullBytes: total("full"), results };
}

async function run({ name, titles, terms, check }) {
  assert.ok(titles.length && terms.length);
  const queries = terms.map(term => ({
    term, expected: titles.flatMap((title, i) => normalize(title).includes(normalize(term)) ? [i + 1] : []),
  }));
  const root = await mkdtemp(join(tmpdir(), "sdb-postings-"));
  try {
    await mkdir(join(root, "node_modules"));
    await symlink(resolve(import.meta.dirname, ".."), join(root, "node_modules/static-db-builder"), "junction");
    const file = join(root, "items.csv");
    const data = "id,title\n" + titles.map((title, i) => [i + 1, '"' + title.replaceAll('"', '""') + '"'].join(",")).join("\n") + "\n";
    await writeFile(file, data);
    const sha256 = createHash("sha256").update(data).digest("hex");
    const variants = [];
    for (const setting of ["omitted", "auto", 32, 64, 128, 256, 512, 1024, 2048]) {
      const row = await measure(root, file, setting, queries);
      variants.push(row);
      console.error(name, setting, row.chosen, row.firstBytes, row.fullBytes, row.files, row.buildMs);
    }
    const [baseline, auto, ...manual] = variants;
    const ratios = {};
    for (const key of ["firstBytes", "fullBytes"]) {
      const best = manual.reduce((a, b) => a[key] < b[key] ? a : b);
      ratios[key] = { best: best.setting, vsBest: auto[key] / best[key], vsOmitted: auto[key] / baseline[key] };
    }
    const report = { name, rows: titles.length, sha256, ratios, variants };
    check?.(report);
    return report;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv.length !== 4) throw Error("Expected a workload module and a new report path");
const suite = await import(pathToFileURL(resolve(process.argv[2])).href);
const reports = [];
for (const workload of await suite.default()) reports.push(await run(workload));
assert.ok(reports.length);
await writeFile(process.argv[3], JSON.stringify(reports, null, 2) + "\n", { flag: "wx" });
