import { workersAssets } from "static-db-builder/host/workers-assets";
import { contains, exact, parquet } from "static-db-builder/engine/parquet/client";
import { integer, nullable, table, text } from "static-db-builder";
import { createClient, type ClientOptions } from "static-db-builder/client";

// forward.exact_names. Former names are kept too, so a legal entity number can appear more than once.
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
    byText: contains(companies.core, {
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

export async function candidates(io: ClientOptions, query: string, city: string) {
  const db = await createClient({ indexes, destination }, io);
  if (!query) return [];
  const matches = (await db.companies.byName(query)).filter(
    (row) => row.local_government_code === city,
  );
  if (matches.length || Array.from(query).length < 2) return matches;
  return db.companies.byText(query, { where: { local_government_code: city } });
}
