// Build one language at a time. The site supplies the rows and their canonical URLs.
import { table, text } from "static-db-builder";
import { json } from "static-db-builder/json";
import { pagefind } from "static-db-builder/pagefind";
import { createClient, type Transport } from "static-db-builder/client";

const articles = table({ id: text(), title: text(), body: text(), screen: text() });
const options = {
  language: "ja",
  fields: [articles.title, articles.body],
  filterBy: [articles.screen],
  select: [articles.id, articles.title, articles.screen],
};

// The build and browser import the same declaration. Pick one for a deployment.
export const direct = () => json(articles, options);
export const words = () => pagefind(articles, options);
export const destination = {
  host: "workers-assets",
  path: "data",
  manifest: "index.json",
  pin: { bundled: true },
} as const;

export async function connect(
  engine: ReturnType<typeof direct | typeof words>,
  input: HTMLInputElement,
  io: Transport,
) {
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
