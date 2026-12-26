import { httpStore, open } from "@queria-io/fdl";
import { attachSql } from "@queria-io/fdl/duckdb";
import { identifier } from "../../../core/names.js";
import { checkSettings } from "../../../core/settings.js";
import { catalogTables, type SourcePlugin } from "../../../core/source.js";

const name = "sdb_source";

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
  identifier(schema);
  return {
    async snapshot(context) {
      const root = url.endsWith("/") ? url : url + "/";
      const found = await open(httpStore(root), version);
      await context.db.run("INSTALL iceberg; LOAD iceberg; INSTALL httpfs; LOAD httpfs");
      await context.db.run(attachSql(name, root, found));
      const tables = await catalogTables(context, name, schema);
      return { version: found.commit, createdAt: found.created, ...tables };
    },
  };
}
