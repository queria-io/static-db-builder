import { workersAssets } from "static-db-builder/host/workers-assets";
import { integer, nullable, table, text } from "static-db-builder";
import { createClient } from "static-db-builder/client";
import {
  contains,
  exact,
  inverted,
  parquet,
  prefix,
} from "static-db-builder/engine/parquet/client";
import { build } from "static-db-builder/engine/parquet/internals";

const t = table({ id: integer(), name: text(), city: nullable(text()) });
const indexes = {
  companies: parquet(t, {
    byId: exact(t.id),
    suggest: prefix(t.name, { order: [t.id] }),
    byText: contains(t.name, { document: t.id, filterBy: t.city }),
    terms: inverted(t.name, {
      filterBy: t.city,
      tokenize: "trigram",
      access: { termsPerQuery: 4 },
    }),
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
const rowId: number = match.id;
const found = await db.companies.terms.terms("京都市");
const [scored] = await db.companies.terms.matches(
  found.map((term) => ({ ...term, weight: 2 })),
  { where: { city: ["京都市"] } },
);
const weight: number = scored.terms[0].weight * scored.terms[0].idf;
const scoredId: number = scored.row.id;
// @ts-expect-error the posting key is not a user column
scored.row.g;
// @ts-expect-error only city was declared as a filter
await db.companies.terms.matches(found, { where: { name: "京都" } });
// @ts-expect-error unknown way to cut text
inverted(t.name, { tokenize: "word" });
// @ts-expect-error a term index needs a text column
contains(t.id);
// @ts-expect-error byId takes a number
await db.companies.byId("1");
// @ts-expect-error the method belongs to companies
await db.byId(1);
// @ts-expect-error no indexes were requested
await db.entries.byId(1);
// @ts-expect-error only city was declared as a filter
await db.companies.byText("京都", { where: { name: "京都" } });
