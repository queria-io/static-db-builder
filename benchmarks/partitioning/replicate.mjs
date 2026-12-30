import assert from "node:assert/strict";
import { join, relative, sep } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { serve } from "./http.mjs";

export async function sampleTitles(dataset, file) {
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    const source = dataset === "postal"
      ? "column06 || column07 || column08 as title from read_csv(?, header=false, all_varchar=true)"
      : "name as title from read_csv(?, header=true, all_varchar=true)";
    const rows = await db.runAndReadAll(
      "select title from (select " + source + ") where length(title)>0 order by md5(title), title limit 10000",
      [file]);
    const titles = rows.getRows().map(([title]) => title);
    assert.equal(titles.length, 10000);
    return titles;
  } finally {
    db.closeSync();
    instance.closeSync();
  }
}

export async function replicate(root, files, results, queries, measure) {
  const dir = join(root, "public");
  const paths = files.map(f => relative(dir, join(f.parentPath, f.name)).split(sep).join("/"));
  const server = await serve(dir, paths);
  let requests = 0, bytes = 0;
  try {
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < results.length; i++) {
        const index = Math.floor(i / queries.length) * queries.length + (i + 4 * pass) % queries.length;
        const local = results[index];
        const http = await measure(queries[index % queries.length], local.limit, server.read);
        assert.equal(http.term, local.term);
        assert.equal(http.pages.length, local.pages.length);
        for (const [j, page] of http.pages.entries()) {
          const control = local.pages[j];
          assert.equal(page.bytes, control.bytes);
          assert.equal(page.reads, control.reads);
          (control.httpMs ??= []).push(page.ms);
        }
        requests += http.pages.at(-1).reads;
        bytes += http.pages.at(-1).bytes;
      }
    }
    const stats = server.stats();
    assert.equal(stats.requests, requests);
    assert.equal(stats.bytes, bytes);
    return stats;
  } finally {
    await server.close();
  }
}
