import { checkSettings } from "../../../core/settings.js";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { local, type Options } from "./local.js";

const pattern = /^([^.].*)\.(csv|parquet)$/i;

/** CSV and Parquet files directly in the folder, by table name. */
export function tablesIn(folder: string): Record<string, string> {
  let names: string[];
  try {
    names = readdirSync(folder).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw Error(`No folder ${folder}. Create it and put CSV or Parquet files there`);
  }
  const tables: Record<string, string> = Object.create(null);
  for (const name of names) {
    const table = pattern.exec(name)?.[1];
    if (!table) continue;
    const path = join(folder, name);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table))
      throw Error(
        `Rename ${path}. The name is used for the table, so use ASCII letters, digits and _`,
      );
    if (tables[table]) throw Error(`Both ${tables[table]} and ${path} are the table ${table}`);
    tables[table] = path;
  }
  if (!Object.keys(tables).length) throw Error(`No CSV or Parquet files in ${folder}`);
  return tables;
}

/** Reads every CSV and Parquet file in the folder. items.csv becomes the table items. */
export const folder = (path: string, options: Options = {}) => {
  checkSettings("folder()", options, ["snapshotDir"]);
  return local(() => tablesIn(path), (file) => (/\.csv$/i.test(file) ? "csv" : "parquet"), options);
};
