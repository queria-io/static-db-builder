import { httpStore, open } from "@queria-io/fdl";
import { attachSql } from "@queria-io/fdl/duckdb";
import { catalogTables, type SourcePlugin } from "../../../core/source.js";

const name = "sdb_source";

/**
 * Reads one version of an FDL dataset through its Iceberg catalog. The FDL library finds the
 * version and refuses the ones whose data was deleted.
 */
export function fdl(url: string, options: { version?: string } = {}): SourcePlugin {
  const { version, ...unknown } = options;
  // Configs run without a type check. An ignored argument could read another version.
  if (Object.keys(unknown).length) throw Error("fdl() takes a URL and { version } only");
  if (version === "") throw Error("Missing FDL version");
  return {
    async snapshot(context) {
      const root = url.endsWith("/") ? url : url + "/";
      const found = await open(httpStore(root), version);
      await context.db.run("INSTALL iceberg; LOAD iceberg; INSTALL httpfs; LOAD httpfs");
      await context.db.run(attachSql(name, root, found));
      const tables = await catalogTables(context, name);
      return { version: found.commit, createdAt: found.created, ...tables };
    },
  };
}
