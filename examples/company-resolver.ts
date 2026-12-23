import { workersAssets } from "static-db-builder/host/workers-assets";
import { exact, fullText, parquet } from "static-db-builder/engine/parquet/client";
import { integer, nullable, table, text } from "static-db-builder";
import { createClient, type Transport } from "static-db-builder/client";

// forward.exact_names. 旧名も保持するので法人番号は一意とは限らない。
const companies = table({
  core: nullable(text()),
  local_government_code: nullable(text()),
  legal_entity_number: nullable(text()),
  legal_form: nullable(text()),
  name: nullable(text()),
  former: nullable(text()),
  town: nullable(integer()),
});

export const indexes = {
  companies: parquet(companies, {
    byNumber: exact(companies.legal_entity_number),
    byName: exact(companies.core),
    byText: fullText(companies.core, {
      document: companies.legal_entity_number,
      filterBy: companies.local_government_code,
    }),
  }),
};

export const destination = {
  host: workersAssets(),
  path: "data",
  manifest: "manifest.json",
  pin: { bundled: true },
} as const;

export async function candidates(io: Transport, query: string, city: string) {
  const db = await createClient({ indexes, destination }, io);
  if (!query) return [];
  const matches = (await db.companies.byName(query)).filter(
    (row) => row.local_government_code === city,
  );
  if (matches.length || Array.from(query).length < 2) return matches;
  return (await db.companies.byText(query, { where: { local_government_code: city } })).map(
    (hit) => hit.row,
  );
}
