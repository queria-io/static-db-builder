import { parquetMetadata } from "hyparquet";
import { tableOfFile } from "../../../../core/host.js";
import { signature as columnSignature } from "./schema.js";

/** Checks written Parquet files and collects the columns of each table. */
export function parquetFiles(check?: (table: string, name: string, data: Uint8Array) => void) {
  const columns: Record<string, string[][]> = {};
  const schemas = new Map<string, string>();
  function inspect(name: string, data: Uint8Array) {
    if (!name.endsWith(".parquet")) throw Error("unexpected asset " + name);
    const table = tableOfFile(name);
    check?.(table, name, data);
    const fields = parquetMetadata(data).schema;
    const signature = JSON.stringify(fields);
    const known = schemas.get(table);
    if (known !== undefined && known !== signature) throw Error("column mismatch " + name);
    if (known === undefined) {
      schemas.set(table, signature);
      columns[table] = columnSignature(fields);
    }
    return table;
  }
  return { columns, inspect };
}
