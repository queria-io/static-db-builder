import { workersAssets } from "static-db-builder/host/workers-assets";
import { allRows, parquet, prefix } from "static-db-builder/engine/parquet/client";
import { table, text } from "static-db-builder";
import { createClient, type ClientOptions } from "static-db-builder/client";

// Stores the article URL as id, the heading as title and the normalized heading as key.
const articles = table({ key: text(), id: text(), title: text() });
export const indexes = {
  articles: parquet(articles, {
    suggest: prefix(articles.key, { order: [articles.id] }),
    all: allRows(articles),
  }),
};
export const destination = {
  host: workersAssets(),
  path: "data",
  manifest: "manifest.json",
  pin: { bundled: true },
} as const;

export async function links(io: ClientOptions, input: string) {
  const db = await createClient({ indexes, destination }, io);
  const key = input.normalize("NFKC").toLowerCase();
  const rows = key ? await db.articles.suggest(key) : await db.articles.all();
  return rows.map((row) => ({ href: row.id, title: row.title }));
}
