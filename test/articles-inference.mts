import { createClient } from "static-db-builder/client";
import { table, text } from "../dist/logical.js";
import { json } from "static-db-builder/json";
import { pagefind } from "static-db-builder/pagefind";
const t = table({ id: text(), title: text(), kind: text() });
const opts = { fields: [t.title], filterBy: [t.kind], select: [t.id], language: "en" };
for (const index of [json(t, opts), pagefind(t, opts)]) {
  const { articles: db } = await createClient(
    {
      indexes: { articles: index },
      destination: {
        host: "workers-assets",
        path: "data",
        manifest: "manifest.json",
        pin: { bundled: true },
      },
    },
    { files: async () => null },
  );
  const detach = db.attach(document.createElement("input"));
  detach();
  const rows = await db.search("a", { where: { kind: "article" } });
  const id: string = rows[0].row.id;
  // @ts-expect-error
  rows[0].row.kind;
  // @ts-expect-error
  db.search("b", { where: { title: "foo" } });
}
import "../examples/udus-articles.js";
