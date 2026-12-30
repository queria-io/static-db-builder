import type { DuckDBConnection } from "@duckdb/node-api";
import type { Index } from "./access.js";

export type BatchSizing = {
  temp: string;
  targetBytes: number;
  files: number;
  sizes: Record<string, number>;
};

export type PrepareContext = {
  sizing?: BatchSizing;
  db: DuckDBConnection;
  rows: string;
  documents?: number;
  primaryTable?: string;
};
type Relations = Record<string, string>;
export type BuildIndex = Index & {
  prepare(name: string, context: PrepareContext): Relations | Promise<Relations>;
};

export async function prepareIndexes(
  db: DuckDBConnection,
  indexes: Record<string, BuildIndex>,
  rows: string,
  documents?: number,
  primaryTable?: string,
  sizing?: BatchSizing,
) {
  const prepared: Record<string, string> = {};
  const context = { db, rows, documents, primaryTable, sizing };
  for (const [name, index] of Object.entries(indexes))
    Object.assign(prepared, await index.prepare(name, context));
  return prepared;
}
