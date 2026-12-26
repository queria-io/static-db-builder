import { checkSettings } from "../../../core/settings.js";
import * as reader from "@queria-io/fdl";
import * as duckdb from "@queria-io/fdl/duckdb";
import { catalogTables, type SourcePlugin } from "../../../core/source.js";
import { identifier } from "../../../core/names.js";

const name = "sdb_source";
const open = (root: string) => reader.httpStore(root);

/** Reads fdl.json. A dataset of FDL 2 has none, and only says so with another file. */
async function checkDataset(store: ReturnType<typeof open>) {
  try {
    return await reader.readConfig(store);
  } catch (error) {
    if (!(error instanceof reader.NotFoundError)) throw error;
    if ((await store.text("datapackage.json")) === null)
      throw Error(`No FDL dataset at ${store.id}: it has no fdl.json`);
    throw Error(`The dataset at ${store.id} is published with FDL 2, which fdl() cannot read`);
  }
}

/**
 * Reads one version of an FDL dataset. The FDL library decides where its files are, refuses
 * expired versions, and finds the other datasets that its views read. schema holds the tables.
 * Default "main".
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
  if (!("DATA_DIR" in reader) || !("planAttach" in duckdb))
    throw Error("fdl() needs @queria-io/fdl 0.32. Run: npm install -D @queria-io/fdl@0.32");
  const { DATA_DIR, readVersion, resolve } = reader;
  const { attachSql, planAttach } = duckdb;
  return {
    async snapshot(context) {
      const { db, table, requested } = context;
      const root = url.endsWith("/") ? url : url + "/";
      const store = open(root);
      const config = await checkDataset(store);
      const id = await resolve(store, version ?? "HEAD");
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
