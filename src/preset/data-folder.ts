import { statSync } from "node:fs";
import type { ConfigPlugin } from "../core/config-plugin.js";
import type { HostPlugin } from "../core/host.js";
import type { SearchSetting } from "../core/plugin.js";
import { query } from "../plugins/engine/parquet/plugin.js";
import { folder, tablesIn } from "../plugins/source/files/folder.js";

export type DataFolder = {
  /** Folder of the source files. Default "data". */
  data?: string;
};
/** The app reads the whole table for query(), so larger files need searches chosen by the user. */
const wholeTable = 10 * 1024 ** 2;

/** Searches every CSV and Parquet file in a folder with query(), and serves the index from host. */
export const dataFolder = (name: string, host: HostPlugin, data = "data"): ConfigPlugin => ({
  name,
  config({ source, indexes }) {
    // The tables of another source are unknown here.
    if (source) return { host };
    const queries = () => {
      const searches: Record<string, Record<string, SearchSetting>> = {};
      for (const [table, path] of Object.entries(tablesIn(data))) {
        if (indexes && Object.hasOwn(indexes, table)) continue;
        const { size } = statSync(path);
        if (size > wholeTable)
          throw Error(
            `${path} has ${size} bytes. query() would read the whole table in the app. Choose its searches in sdb.config.ts, such as indexes: { ${table}: { byId: exact("id") } }`,
          );
        searches[table] = { query: query() };
      }
      return searches;
    };
    return { source: folder(data), indexes: queries, host };
  },
});
