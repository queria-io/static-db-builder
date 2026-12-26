import { workersAssets } from "static-db-builder/host/workers-assets";
import { exact, parquet } from "static-db-builder/engine/parquet/client";
import { integer, list, nullable, table, text } from "static-db-builder";
import { createClient, type ClientOptions } from "static-db-builder/client";

// The town name index of town.index_town_name. numbers holds the numbers of each town name.
const towns = table({
  name_key: nullable(text()),
  name_bucket: nullable(integer()),
  name: nullable(text()),
  local_government_code: nullable(text()),
  chome: nullable(integer()),
  small_administrative_unit: nullable(text()),
  numbers: nullable(list(nullable(integer()))),
});

export const indexes = { towns: parquet(towns, { byName: exact(towns.name_key) }) };
export const destination = {
  host: workersAssets(),
  path: "data",
  manifest: "manifest.json",
  pin: { bundled: true },
} as const;

export async function candidates(io: ClientOptions, normalizedName: string) {
  const db = await createClient({ indexes, destination }, io);
  const rows = await db.towns.byName(normalizedName);
  return rows.map((row) => ({
    name: row.name,
    city: row.local_government_code,
    numbers: row.numbers?.filter((n) => n !== null) ?? [],
  }));
}
