import type { DuckDBConnection } from "@duckdb/node-api";
import { identifier } from "./names.js";
import { describe } from "./source-schema.js";

type Version = { version: string; createdAt?: string | null };
export type Catalog = Version & { catalog: string };
export type Files = Version & { files: readonly string[] };
export type SourceTable = {
  /** Trusted DuckDB relation with deletes and column mapping already applied. */
  relation: string;
  schema: Awaited<ReturnType<typeof describe>>;
  /** Columns read as raw text, whose type is still to be decided. */
  untyped?: readonly string[];
  /** A stored table rather than a view, so its row order does not depend on the thread count. */
  stored?: boolean;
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
    table?: string;
    requested: readonly string[];
    outDir?: string;
  }): Promise<SourceSnapshot>;
};
type Provider<T> = T | (() => Promise<T>);
export type SourceConfig =
  | { source: SourcePlugin; schema?: never; table?: string; documents?: string }
  | { source: Provider<Catalog>; schema: string; table: string; documents?: string }
  | { source: Provider<Files>; schema?: never; table?: never; documents?: never };
export type Source = SourceConfig["source"];

type Context = Parameters<SourcePlugin["snapshot"]>[0];

/** The requested tables in a schema of a catalog that is already attached under `catalog`. */
export async function catalogTables(
  { db, table, requested }: Context,
  catalog: string,
  schema: string,
) {
  if (!table) throw Error("missing table");
  const found = await db.runAndReadAll(
    `select table_name, table_type from information_schema.tables where table_catalog='${catalog}' and table_schema='${identifier(schema)}'`,
  );
  const available = new Map(found.getRows().map(([name, type]) => [String(name), String(type)]));
  const tables: Record<string, SourceTable> = Object.create(null);
  for (const name of new Set([table, ...requested])) {
    if (!available.has(name)) continue;
    const relation = `${catalog}."${schema}"."${identifier(name)}"`;
    tables[name] = {
      relation,
      schema: await describe(db, relation),
      stored: available.get(name) === "BASE TABLE",
    };
  }
  return { primary: table, tables };
}

export function catalogSource(input: Catalog, schema = "main"): SourcePlugin {
  return {
    async snapshot(context) {
      const { db } = context;
      if (!context.table) throw Error("missing table");
      if (/^ducklake:https?:/i.test(input.catalog))
        await db.run("INSTALL ducklake; LOAD ducklake; INSTALL httpfs; LOAD httpfs");
      await db.run(`ATTACH '${input.catalog.replaceAll("'", "''")}' AS c (READ_ONLY)`);
      const tables = await catalogTables(context, "c", schema);
      return { version: input.version, createdAt: input.createdAt, ...tables };
    },
  };
}

// Reject implicit casts between files. DuckDB carries the full logical types,
// including nested values, through the build without a JS type mapping.
export async function parquetFiles(db: DuckDBConnection, files: readonly string[]) {
  if (!Array.isArray(files) || !files.length) throw Error("missing Parquet files");
  let schema: string | undefined;
  const paths = [];
  for (const file of files) {
    if (typeof file !== "string" || !file || /[?*\[\]]/.test(file))
      throw Error("expected explicit Parquet paths");
    const path = "'" + file.replaceAll("'", "''") + "'";
    const fields = await db.runAndReadAll(
      `describe select * from read_parquet(${path}, hive_partitioning=false)`,
    );
    const signature = JSON.stringify(fields.getRows());
    if (schema !== undefined && schema !== signature)
      throw Error(
        "incompatible Parquet columns: " +
          file +
          ". Match column order and types to " +
          files[0] +
          " before building.",
      );
    schema = signature;
    paths.push(path);
  }
  return `[${paths.join(",")}]`;
}

function fileSource(input: Files): SourcePlugin {
  return {
    async snapshot({ db }) {
      const list = await parquetFiles(db, input.files);
      const relation = `read_parquet(${list}, hive_partitioning=false)`;
      const stats = await db.runAndReadAll(
        `select sum(file_size_bytes) from parquet_file_metadata(${list})`,
      );
      const bytes = Number(stats.value(0, 0));
      return {
        version: input.version,
        createdAt: input.createdAt,
        primary: "input",
        unnamed: true,
        tables: { input: { relation, schema: await describe(db, relation), bytes } },
      };
    },
  };
}

// The catalog and explicit-version file APIs predate the plugin contract.
export async function plugin(source: Source, schema?: string): Promise<SourcePlugin> {
  if ("snapshot" in source) {
    if (schema !== undefined)
      throw Error('Set the schema in the source, such as fdl(url, { schema: "main" })');
    return source;
  }
  const input = typeof source === "function" ? await source() : source;
  if (!input.version || ("catalog" in input && !input.catalog))
    throw Error("missing catalog or version");
  return "files" in input ? fileSource(input) : catalogSource(input, schema);
}
