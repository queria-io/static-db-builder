import { parquet, prefix } from "static-db-builder/parquet/client";
import { all, table, text } from "static-db-builder";
import { createClient, type Transport } from "static-db-builder/client";

// 記事の URL を id、見出しを title、正規化した見出しを key として保存する。
const articles = table({ key: text(), id: text(), title: text() });
export const indexes = {
  titles: parquet(articles, { suggest: prefix(articles.key, { order: [articles.id] }) }),
};
export const auxiliary = { articles: all(articles) };
export const destination = {
  host: "workers-assets",
  path: "data",
  manifest: "manifest.json",
  pin: { bundled: true },
} as const;

export async function links(io: Transport, input: string) {
  const db = await createClient({ indexes, auxiliary, destination }, io);
  const key = input.normalize("NFKC").toLowerCase();
  const rows = key ? await db.titles.suggest(key) : await db.articles.all();
  return rows.map((row) => ({ href: row.id, title: row.title }));
}
