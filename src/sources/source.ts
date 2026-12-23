import type { DuckDBConnection } from "@duckdb/node-api";
import { identifier } from "../core/names.js";
import { describe } from "../core/source-schema.js";
import { legacyFiles } from "./files.js";

type Version = { version: string; createdAt?: string | null };
export type Catalog = Version & { catalog: string };
export type Files = Version & { files: readonly string[] };
export type SourceTable = {
  /** Trusted DuckDB relation with deletes and column mapping already applied. */
  relation: string;
  schema: Awaited<ReturnType<typeof describe>>;
  /** Columns read as raw text, whose type is still to be decided. */
  untyped?: readonly string[];
  reusableFiles?: readonly { path: string; hash: string; bytes: number }[];
  bytes?: number;
};
export type SourceSnapshot = Version & {
  primary: string;
  tables: Record<string, SourceTable>;
  /** Unnamed single inputs also feed plain auxiliary views of the same rows. */
  unnamed?: boolean;
};
export type SourcePlugin = {
  snapshot(context: {
    db: DuckDBConnection;
    schema: string;
    table?: string;
    requested: readonly string[];
    outDir?: string;
  }): Promise<SourceSnapshot>;
};
type Provider<T> = T | (() => Promise<T>);
export type SourceConfig =
  | { source: SourcePlugin; schema?: string; table?: string; documents?: string }
  | { source: Provider<Catalog>; schema: string; table: string; documents?: string }
  | { source: Provider<Files>; schema?: never; table?: never; documents?: never };
export type Source = SourceConfig["source"];

export function catalogSource(input: Catalog): SourcePlugin {
  return {
    async snapshot({ db, schema, table, requested }) {
      if (!table) throw Error("missing table or schema");
      if (/^ducklake:https?:/i.test(input.catalog))
        await db.run("INSTALL ducklake; LOAD ducklake; INSTALL httpfs; LOAD httpfs");
      await db.run(`ATTACH '${input.catalog.replaceAll("'", "''")}' AS c (READ_ONLY)`);
      const found = await db.runAndReadAll(
        `select table_name from information_schema.tables where table_catalog='c' and table_schema='${identifier(schema)}'`,
      );
      const available = new Set(found.getRows().map(([name]) => String(name)));
      const tables: Record<string, SourceTable> = Object.create(null);
      for (const name of new Set([table, ...requested])) {
        if (!available.has(name)) continue;
        const relation = `c."${schema}"."${identifier(name)}"`;
        tables[name] = { relation, schema: await describe(db, relation) };
      }
      return { version: input.version, createdAt: input.createdAt, primary: table, tables };
    },
  };
}

// The catalog and explicit-version file APIs predate the plugin contract.
export async function plugin(source: Source): Promise<SourcePlugin> {
  if ("snapshot" in source) return source;
  const input = typeof source === "function" ? await source() : source;
  if (!input.version || ("catalog" in input && !input.catalog))
    throw Error("missing catalog or version");
  return "files" in input ? legacyFiles(input) : catalogSource(input);
}
