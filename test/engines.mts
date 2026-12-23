import { workersAssets } from "static-db-builder/host/workers-assets";
import { integer, nullable, table, text } from "static-db-builder";
import { createClient } from "static-db-builder/client";
import { exact, fullText, parquet, prefix } from "static-db-builder/engine/parquet/client";
import { build } from "static-db-builder/build";

const t = table({ id: integer(), name: text(), city: nullable(text()) });
const indexes = {
  companies: parquet(t, {
    byId: exact(t.id),
    suggest: prefix(t.name, { order: [t.id] }),
    byText: fullText(t.name, { document: t.id, filterBy: t.city }),
  }),
  entries: parquet(t),
};
const destination = {
  host: workersAssets(),
  path: "data",
  manifest: "index.json",
  pin: { bundled: true },
} as const;
await build({
  indexes,
  destination,
  source: { files: ["input.parquet"], version: "v1" },
  outDir: "out",
});
const db = await createClient({ indexes, destination }, { files: async () => null });
const city: string | null = (await db.companies.byId(1))[0].city;
const id: number = (await db.companies.suggest("京都"))[0].id;
const name: string = (await db.entries.all())[0].name;
const [match] = await db.companies.byText("京都", { where: { city: "京都市" } });
const score: number = match.score;
const rowId: number = match.row.id;
// @ts-expect-error byId takes a number
await db.companies.byId("1");
// @ts-expect-error the method belongs to companies
await db.byId(1);
// @ts-expect-error no indexes were requested
await db.entries.byId(1);
// @ts-expect-error only city was declared as a filter
await db.companies.byText("京都", { where: { name: "京都" } });
