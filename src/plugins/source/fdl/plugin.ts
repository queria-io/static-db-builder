import { DATA_DIR, httpStore, readConfig, readVersion, resolve } from "@queria-io/fdl";
import { attachSql, planAttach } from "@queria-io/fdl/duckdb";
import { catalogTables, type SourcePlugin } from "../../../core/source.js";
import { identifier } from "../../../core/names.js";

const name = "sdb_source";
const open = (root: string) => httpStore(root);

/**
 * Reads one version of an FDL dataset. The FDL library decides where its files are, refuses
 * expired versions, and finds the other datasets that its views read. schema holds the tables.
 * Default "main".
 */
export function fdl(
  url: string,
  options: { version?: string; schema?: string } = {},
): SourcePlugin {
  const { version, schema = "main", ...unknown } = options;
  // Configs run without a type check. An ignored argument could read another version.
  if (Object.keys(unknown).length) throw Error("fdl() takes a URL and { version, schema } only");
  if (version === "") throw Error("Missing FDL version");
  identifier(schema);
  return {
    async snapshot(context) {
      const { db, table, requested } = context;
      const root = url.endsWith("/") ? url : url + "/";
      const store = open(root);
      const [config, id] = await Promise.all([readConfig(store), resolve(store, version ?? "HEAD")]);
      const { record } = await readVersion(store, id, config);
      await db.run("INSTALL ducklake; LOAD ducklake; INSTALL httpfs; LOAD httpfs");
      await db.run(
        attachSql({
          name,
          url: root,
          version: id,
          metadata: `${root}versions/${id}/metadata.db`,
          dataPath: root + DATA_DIR,
        }),
      );
      // Only views read other datasets. Attaching those for stored tables would cost time, and
      // fail when two of them name different versions of a third one.
      const views = await db.runAndReadAll(
        `select table_name from information_schema.tables where table_catalog='${name}'
         and table_schema='${schema}' and table_type='VIEW'`,
      );
      const wanted = new Set([table, ...requested]);
      if (views.getRows().some(([view]) => wanted.has(String(view)))) {
        const plan = await planAttach(open, { [name]: { url: root, version: id } });
        for (const entry of plan) if (entry.name !== name) await db.run(attachSql(entry));
      }
      const tables = await catalogTables(context, name, schema);
      return { version: id, createdAt: record.created_at, ...tables };
    },
  };
}
