import { workersAssets } from "static-db-builder/host/workers-assets";
import { allRows, parquet, prefix } from "static-db-builder/engine/parquet/client";
import { table, text } from "static-db-builder";
import { createClient, type Transport } from "static-db-builder/client";

// 記事の URL を id、見出しを title、正規化した見出しを key として保存する。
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

export async function links(io: Transport, input: string) {
  const db = await createClient({ indexes, destination }, io);
  const key = input.normalize("NFKC").toLowerCase();
  const rows = key ? await db.articles.suggest(key) : await db.articles.all();
  return rows.map((row) => ({ href: row.id, title: row.title }));
}
