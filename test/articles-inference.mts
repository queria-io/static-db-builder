import { workersAssets } from "static-db-builder/host/workers-assets";
import { createClient } from "static-db-builder/client";
import { table, text } from "../dist/core/logical.js";
import { pagefind } from "static-db-builder/engine/pagefind/client";
const t = table({ id: text(), title: text(), kind: text() });
const opts = { fields: [t.title], filterBy: [t.kind], select: [t.id], language: "en" };
for (const index of [pagefind(t, opts)]) {
  const { articles: db } = await createClient(
    {
      indexes: { articles: index },
      destination: {
        host: workersAssets(),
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
