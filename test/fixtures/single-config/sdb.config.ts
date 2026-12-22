import { table, text } from "static-db-builder";
import { exact, fullText, parquet, prefix } from "static-db-builder/parquet";
import { csv, httpPublished, type BuildConfig } from "static-db-builder/build";

const items = table({ id: text(), title: text(), kind: text() });

export const search = {
  indexes: {
    items: parquet(items, {
      byId: exact(items.id),
      suggest: prefix(items.title),
      words: fullText(items.title, { document: items.id, filterBy: items.kind }),
    }),
  },
  destination: {
    host: "workers-assets",
    path: "data",
    manifest: "manifest.json",
    pin: { bundled: true },
  },
} as const;

export default (): BuildConfig => ({
  ...search,
  source: csv("./private/items.csv"),
  outDir: "./out",
  check: {
    reference: httpPublished(
      new URL("https://private.example/"),
      process.env.PRIVATE_TOKEN ?? "",
      search.destination,
    ),
    inputs: ["./private/queries.jsonl"],
    answer: async () => true,
  },
});
