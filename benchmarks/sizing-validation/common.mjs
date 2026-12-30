import assert from "node:assert/strict";
import { createClient } from "static-db-builder/client";
import { mixes, sampleQueries } from "../partitioning/queries.mjs";

export function queries(rows, count) {
  const texts = rows.map(row => row.title.normalize("NFKC").toLowerCase());
  const categories = rows.map(row => row.category);
  return Object.entries({ typing: 22, lookup: 33 }).flatMap(([mix, seed]) => {
    const draws = sampleQueries(texts, mixes[mix], 300, seed, categories);
    return Array.from({ length: count }, (_, i) => {
      const index = count === 300 ? i : 12 * i + i % 2;
      const { text, category } = draws[index];
      const ids = [];
      for (let j = 0; j < texts.length && ids.length < 20; j++)
        if ((!category || categories[j] === category) && texts[j].includes(text)) ids.push(j + 1);
      return { mix, index, text, category, ids };
    });
  });
}

export async function first(search, q, read) {
  let bytes = 0, gets = 0, dictionary = 0;
  const start = performance.now();
  const db = await createClient(search, {
    async files(path) {
      const data = await read(path);
      gets++;
      bytes += data.length;
      if (path.includes("/terms/")) dictionary += data.length;
      return Uint8Array.from(data).buffer;
    },
  });
  const page = await db.items.find.page(q.text, { limit: 20, ...(q.category && { where: { category: q.category } }) });
  const ms = performance.now() - start;
  assert.deepEqual(page.rows.map(r => r.id), q.ids, q.mix + " " + q.index);
  return { bytes, gets, dictionary, ms };
}

export function details({ files, indexBytes, buildMs, peakMB, chosen, manifest }) {
  const tables = Object.entries(manifest.engines.parquet.metadata.tables);
  const buckets = Object.fromEntries(tables.map(([key, value]) => [key, value.buckets]));
  return { files, indexBytes, buildMs, peakMB, chosen, buckets };
}
