import * as reader from "@queria-io/fdl";
import * as duckdb from "@queria-io/fdl/duckdb";
import { identifier } from "../../../core/names.js";
import { checkSettings } from "../../../core/settings.js";
import { catalogTables, type SourcePlugin } from "../../../core/source.js";

const name = "sdb_source";

/** Says why a dataset without a version list cannot be read. One of FDL 0.x has fdl.json instead. */
async function explain(store: reader.Store, error: unknown): Promise<never> {
  const refused = error instanceof reader.NotFoundError || error instanceof reader.FdlError;
  if (!refused || (await store.text("datapackage.json")) !== null) throw error;
  if ((await store.text("fdl.json")) === null)
    throw Error(`No FDL dataset at ${store.id}: it has no datapackage.json`);
  throw Error(`The dataset at ${store.id} is published with FDL 0.x, which fdl() cannot read`);
}

/**
 * Reads one version of an FDL dataset through its Iceberg catalog. The FDL library finds the
 * version and refuses the ones whose data was deleted. schema holds the tables. Default "main".
 */
export function fdl(
  url: string,
  options: { version?: string; schema?: string } = {},
): SourcePlugin {
  checkSettings("fdl()", options, ["version", "schema"]);
  const { version, schema = "main" } = options;
  if (version === "") throw Error("Missing FDL version");
  if (!/^https?:\/\//.test(url)) throw Error(`fdl() takes the URL of a dataset, not ${url}`);
  identifier(schema);
  // Named imports would stop with an error of Node that does not say which version to install.
  if (!("open" in reader))
    throw Error("fdl() needs @queria-io/fdl 0.35 or later. Run: npm install -D @queria-io/fdl");
  return {
    async snapshot(context) {
      const root = url.endsWith("/") ? url : url + "/";
      const store = reader.httpStore(root);
      const found = await reader.open(store, version).catch((error) => explain(store, error));
      await context.db.run("INSTALL iceberg; LOAD iceberg; INSTALL httpfs; LOAD httpfs");
      await context.db.run(duckdb.attachSql(name, root, found));
      const tables = await catalogTables(context, name, schema);
      return { version: found.commit, createdAt: found.created, ...tables };
    },
  };
}
