import { httpStore, readRecord } from "@queria-io/fdl";
import { attachSql, planAttach } from "@queria-io/fdl/duckdb";
import { catalogTables, type SourcePlugin } from "../../sources/source.js";

const name = "sdb_source";
const open = (root: string) => httpStore(root);

/**
 * Reads one version of an FDL dataset. The FDL library decides where its files are, refuses
 * expired versions, and finds the other datasets that its views read.
 */
export function fdl(url: string, options: { version?: string } = {}): SourcePlugin {
  const { version, ...unknown } = options;
  // Configs run without a type check. An ignored argument could read another version.
  if (Object.keys(unknown).length) throw Error("fdl() takes a URL and { version } only");
  if (version === "") throw Error("Missing FDL version");
  return {
    async snapshot(context) {
      const plan = await planAttach(open, { [name]: { url, version } });
      const source = plan.find((entry) => entry.name === name)!;
      const { record } = await readRecord(open(source.url), source.version);
      await context.db.run("INSTALL ducklake; LOAD ducklake; INSTALL httpfs; LOAD httpfs");
      for (const entry of plan) await context.db.run(attachSql(entry));
      const tables = await catalogTables(context, name);
      return { version: source.version, createdAt: record.created_at, ...tables };
    },
  };
}
