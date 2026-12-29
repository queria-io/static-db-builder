// CHROME=/path/to/chrome node test/incremental-browser.mjs [input.parquet]
// Input columns: id, name, kind. Only aggregate measurements leave the temporary directory.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, symlink, readFile, writeFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { buildProject } from "static-db-builder/build";
import { buildIncrementalContains } from "static-db-builder/incremental";
import { contains } from "static-db-builder/engine/parquet";
import { local } from "static-db-builder/host/local";
import { parquet } from "static-db-builder/source/parquet";

const dir = await mkdtemp(join(tmpdir(), "sdb-browser-"));
const quote = (s) => "'" + s.replaceAll("'", "''") + "'";
const instance = await DuckDBInstance.create(":memory:");
const db = await instance.connect();
let browser;
const files = new Map();
let bytes = 0,
  gets = 0;
const server = createServer((req, res) => {
  const data = files.get(req.url);
  if (req.url === "/") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>Search test</title>");
    return;
  }
  if (!data) {
    res.writeHead(404);
    res.end();
    return;
  }
  bytes += data.length;
  gets++;
  setTimeout(() => {
    res.writeHead(200, { "cache-control": "no-store", "content-length": data.length });
    res.end(data);
  }, 20);
});
async function index(root, prefix) {
  let size = 0;
  for (const file of await readdir(root, { recursive: true })) {
    const path = join(root, file);
    if (!(await stat(path)).isFile()) continue;
    const url = "/" + prefix + "/" + file;
    const body = await readFile(path);
    if (!files.has(url)) size += body.length;
    else assert.ok(files.get(url).equals(body));
    files.set(url, body);
  }
  return size;
}
try {
  await mkdir(join(dir, "node_modules"));
  await symlink(
    fileURLToPath(new URL("..", import.meta.url)),
    join(dir, "node_modules/static-db-builder"),
  );
  const source = process.argv[2]
    ? `read_parquet(${quote(process.argv[2])})`
    : "(select i id, 'Sample '||md5(i::varchar) as name,'group' as kind from range(10200) t(i))";
  await db.run(
    `create table data as select id::varchar id,name::varchar as name,kind::varchar as kind,row_number() over(order by id) as pos from ${source} order by pos limit 10200`,
  );
  await db.run("create table first_data as select * from data where pos<=10000");
  const original = (
    await db.runAndReadAll("select * exclude(pos) from data order by pos")
  ).getRowObjects();
  assert.equal(original.length, 10200);
  const snapshot = async (i) => {
    const path = join(dir, "snapshot" + i + ".parquet");
    await db.run(
      `copy (select * exclude(pos) from data where pos<=${i ? 10200 : 10000} order by pos) to ${quote(path)} (format parquet)`,
    );
    return path;
  };
  const base = await snapshot(0),
    directory = join(dir, "incremental");
  const options = { base, directory, key: "id", column: "name" };
  await buildIncrementalContains({ ...options, current: base });
  const baseBytes = await index(join(directory, "public"), "inc");
  await new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  browser = await chromium.launch({ executablePath: process.env.CHROME });
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + server.address().port);
  const report = { browser: browser.version(), baseBytes, versions: [] };
  const piece = (row) => Array.from(row.name).slice(0, 3).join("");
  const queries = [
    "AddedRow",
    "ChangedRow",
    "RestoredRow",
    "NoSuchRow",
    ...[0, 49, 50, 99, 100, 149, 150, 199, 200, 249, 250, 2000, 6000, 9000, 10000, 10199].map((i) =>
      piece(original[i]),
    ),
  ];
  assert(queries.every((q) => Array.from(q).length >= 2));
  for (let i = 1; i <= 4; i++) {
    if (i === 1) await db.run("update data set name='AddedRow'||name where pos>10000");
    if (i === 2)
      await db.run(
        "update data set name='ChangedRow'||pos where pos<=100; update data set kind='modified' where pos between 101 and 150",
      );
    if (i === 3)
      await db.run(
        "create table saved as select * from data where pos between 151 and 250; delete from data where pos between 151 and 250",
      );
    if (i === 4) {
      await db.run(
        "insert into data select id,'RestoredRow'||pos,kind,pos from saved where pos<=200",
      );
      await db.run(
        `update data set name=b.name from first_data b where data.pos=b.pos and data.pos<=50`,
      );
    }
    const current = await snapshot(i);
    const rows = (
      await db.runAndReadAll("select * from read_parquet(" + quote(current) + ")")
    ).getRowObjects();
    const result = await buildIncrementalContains({ ...options, current });
    assert.deepEqual(
      [result.added, result.updated, result.deleted],
      [
        [200, 0, 0],
        [200, 150, 0],
        [200, 150, 100],
        [200, 150, 50],
      ][i - 1],
    );
    const inc = await index(join(directory, "public"), "inc");
    const fullDir = join(dir, "full" + i);
    const output = join(fullDir, "full.ts");
    await buildProject({
      source: parquet({ items: current }, { snapshotDir: join(dir, "sources") }),
      host: local(join(fullDir, "data")),
      output,
      indexes: { items: { find: contains("name", { document: "id" }) } },
    });
    const full = await index(join(fullDir, "data"), "full" + i + "/data");
    const bundle = await build({
      stdin: {
        contents: `
 import {openSearch} from './incremental/search.ts';
 import {search} from './full${i}/full.ts';
 import {createClient} from 'static-db-builder/client';
 window.runSearch=async(mode,q,repeat)=>{
 const start=performance.now();
 if(!repeat) window.find=mode==='inc'?await openSearch('/inc/'):(await createClient(search,{from:'/full${i}/'})).items.find;
 const hits=await window.find(q);
 return {ms:performance.now()-start,hits};
 };`,
        resolveDir: dir,
      },
      bundle: true,
      platform: "browser",
      write: false,
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const samples = [];
    const sort = (xs) => xs.sort((a, b) => a.id.localeCompare(b.id));
    for (let trial = 0; trial < 3; trial++)
      for (const [j, q] of queries.entries()) {
        const gold = sort(rows.filter((r) => r.name.includes(q)));
        for (const mode of (trial + j + i) % 2 ? ["inc", "full"] : ["full", "inc"])
          for (const repeat of [false, true]) {
            bytes = 0;
            gets = 0;
            const { hits, ms } = await page.evaluate(
              (args) => window.runSearch(...args),
              [mode, q, repeat],
            );
            assert.ok(
              JSON.stringify(sort(hits).map((r) => [r.id, r.name, r.kind])) ===
                JSON.stringify(gold.map((r) => [r.id, r.name, r.kind])),
              `mismatch at ${i} ${j} ${mode}`,
            );
            samples.push({ trial, j, mode, repeat, ms, bytes, gets, hits: hits.length });
          }
      }
    const { added, updated, deleted } = result;
    report.versions.push({ i, added, updated, deleted, inc, full, samples });
    console.log({ i, added, updated, deleted, inc, full });
  }
  if (process.env.RESULT) await writeFile(process.env.RESULT, JSON.stringify(report) + "\n");
  for (const mode of ["full", "inc"])
    for (const repeat of [false, true]) {
      const a = report.versions
        .flatMap((v) => v.samples)
        .filter((r) => r.mode === mode && r.repeat === repeat);
      const values = a.map((r) => r.ms).sort((a, b) => a - b);
      console.log({
        mode,
        repeat,
        count: a.length,
        p50: values[Math.ceil(0.5 * a.length) - 1],
        p95: values[Math.ceil(0.95 * a.length) - 1],
        bytes: a.reduce((s, r) => s + r.bytes, 0) / a.length,
        gets: a.reduce((s, r) => s + r.gets, 0) / a.length,
      });
    }
} finally {
  await browser?.close();
  server.close();
  db.closeSync();
  instance.closeSync();
  await rm(dir, { recursive: true, force: true });
}
