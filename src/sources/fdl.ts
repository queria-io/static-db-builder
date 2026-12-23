import { catalogTables, type SourcePlugin } from "./source.js";

const name = "sdb_source";

function missing(error: unknown): never {
  if ((error as { code?: string }).code !== "ERR_MODULE_NOT_FOUND") throw error;
  throw Error("fdl() needs the @queria-io/fdl package. Run npm install -D @queria-io/fdl", {
    cause: error,
  });
}

// Each import has its own catch, so that bundlers accept projects without the package.
async function library() {
  const { httpStore, readRecord } = await import("@queria-io/fdl").catch(missing);
  const { attachSql, planAttach } = await import("@queria-io/fdl/duckdb").catch(missing);
  return { httpStore, readRecord, attachSql, planAttach };
}

/**
 * Reads one version of an FDL dataset. The FDL library decides where its files are, refuses
 * expired versions, and finds the other datasets that its views read.
 */
export function fdl(url: string, options: { version?: string } = {}): SourcePlugin {
  const { version, ...unknown } = options;
  // Configs run without a type check. An ignored argument could read another version.
  if (Object.keys(unknown).length) throw Error("fdl() takes a URL and { version } only");
  return {
    async snapshot(context) {
      if (version === "") throw Error("Missing FDL version");
      const { httpStore, readRecord, attachSql, planAttach } = await library();
      const open = (root: string) => httpStore(root);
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
