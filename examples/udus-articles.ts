// Build one language at a time. The site supplies the rows and their canonical URLs.
import { workersAssets } from "static-db-builder/host/workers-assets";
import { table, text } from "static-db-builder";
import { pagefind } from "static-db-builder/engine/pagefind/client";
import { createClient, type ClientOptions } from "static-db-builder/client";

const articles = table({ id: text(), title: text(), body: text(), screen: text() });
const options = {
  language: "ja",
  fields: [articles.title, articles.body],
  filterBy: [articles.screen],
  select: [articles.id, articles.title, articles.screen],
};

// The build and browser import the same declaration.
export const engine = pagefind(articles, options);
export const destination = {
  host: workersAssets(),
  path: "data",
  manifest: "index.json",
  pin: { bundled: true },
} as const;

export async function connect(input: HTMLInputElement, io: ClientOptions) {
  const db = await createClient({ indexes: { articles: engine }, destination }, io);
  const detach = db.articles.attach(input);
  return {
    detach,
    search(q: string, screen: string, limit = 10) {
      const where = { screen };
      return db.articles.search(q, { limit, where });
    },
  };
}
