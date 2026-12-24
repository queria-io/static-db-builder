import { statSync } from "node:fs";
import type { ConfigPlugin } from "../core/config-plugin.js";
import type { SearchSetting } from "../core/plugin.js";
import { query } from "../plugins/engine/parquet/plugin.js";
import { folder, tablesIn } from "../plugins/source/files/folder.js";

/** The app reads the whole table for query(), so larger files need searches chosen by the user. */
const wholeTable = 10 * 1024 ** 2;

/** Searches every CSV and Parquet file in a folder with query(). */
export const dataFolder = (data = "data"): ConfigPlugin => ({
  name: "dataFolder()",
  config({ source, indexes }) {
    // The tables of another source are unknown here.
    if (source) return {};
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
    return { source: folder(data), indexes: queries };
  },
});
