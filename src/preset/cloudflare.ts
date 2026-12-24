import { statSync } from "node:fs";
import type { ConfigPlugin } from "../core/config-plugin.js";
import type { SearchSetting } from "../core/plugin.js";
import { query } from "../plugins/engine/parquet/plugin.js";
import { r2 } from "../plugins/host/object-storage/r2.js";
import { folder, tablesIn } from "../plugins/source/files/folder.js";

/** The app reads the whole table for query(), so larger files need searches chosen by the user. */
const wholeTable = 10 * 1024 ** 2;

/**
 * Searches the files in a folder and serves them from R2.
 * source: every CSV and Parquet file in data. indexes: query() for each table. host: r2().
 */
export const cloudflare = ({
  data = "data",
  ...bucket
}: Parameters<typeof r2>[0] & {
  /** Folder of the source files. Default "data". */
  data?: string;
}): ConfigPlugin => ({
  name: "cloudflare()",
  config({ source, indexes }) {
    const host = r2(bucket);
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
