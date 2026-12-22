import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import { splitIndexes, type AssetEngine } from "./engine.js";
import { verifySource, writeDeclaration } from "./pull.js";
import type { LogicalSchema } from "./logical.js";
import { contracts } from "./contracts.js";
import { build as buildTables } from "./tables.js";
import { identifier } from "./planner/layout.js";
import { resolve } from "node:path";
import { prefix } from "./target.js";
import { plan, readPlanner, type Tables, type Target, type Planner } from "./planner/plan.js";
import { prepareIndexes, type BuildIndex } from "./prepare.js";
import { defaultPlanner as write, type WritePlanner } from "./planner/write.js";
export const defaultPlanner = { ...readPlanner, write };
export type { WritePlanner };
export type { BuildIndex, PrepareContext } from "./prepare.js";
import { checkSearch, type SearchCheck, type Published } from "./queries.js";
import { createClient } from "./client.js";
export type { SearchCheck, Published };
export { httpPublished } from "./queries.js";

import { plugin, type SourceConfig as InputConfig, type SourceSnapshot } from "./sources/source.js";
export { describe as describeSource } from "./pull.js";
export { fdl } from "./sources/fdl.js";
export { csv, parquet } from "./sources/files.js";
export type { Source, SourcePlugin, SourceSnapshot, SourceTable } from "./sources/source.js";

type Columns = Record<string, readonly (readonly string[])[]>;
/**
 * In sdb.config.ts, export `search` for the app and default-export a function
 * returning these settings. Bundlers then drop the source, paths and environment
 * variables from the app, and the app never evaluates them.
 */
export type BuildConfig<Q = unknown> = {
  indexes: Record<string, (BuildIndex & { logical?: LogicalSchema }) | AssetEngine>;
  format?: "json" | "parquet";
  tables?: import("./planner/write.js").Overrides;
  planner?: Planner & { write?: WritePlanner };
  destination: Target;
  outDir: string;
  /** Combined searches for the client, such as exactThenText. Used by check. */
  queries?: Parameters<typeof createClient>[0]["queries"];
  // The client type depends on the declarations, so check.answer annotates its db.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  check?: SearchCheck<Q, any, any> | false;
  auxiliary?: Tables;
  columns?: Columns;
} & InputConfig;

// Keep the existing connection-based API for callers with their own preparation.
export function build<Q>(...args: [BuildConfig<Q>] | Parameters<typeof buildTables>) {
  return args.length === 1 ? configured(args[0]) : buildTables(...args);
}

type SourceConfig = Pick<BuildConfig<unknown>, "source" | "table" | "schema"> & { outDir?: string };

export function pull(config: SourceConfig) {
  return withSource(config, ({ db, relation }) => writeDeclaration(db, relation));
}

async function withSource<T>(
  config: SourceConfig,
  run: (ctx: {
    db: DuckDBConnection;
    schema: string;
    relation: string;
    input: SourceSnapshot;
  }) => Promise<T>,
  requested: readonly string[] = [],
) {
  const schema = identifier(config.schema ?? "main");
  const provider = await plugin(config.source);
  const instance = await DuckDBInstance.create(":memory:", {
    threads: "1",
    preserve_insertion_order: "true",
    memory_limit: "2048MiB",
  });
  try {
    const db = await instance.connect();
    try {
      const input = await provider.snapshot({
        db,
        schema,
        table: config.table,
        requested,
        outDir: config.outDir,
      });
      if (!input.version || !Object.hasOwn(input.tables, input.primary))
        throw Error("Missing source version or primary table " + input.primary);
      return await run({ db, schema, relation: input.tables[input.primary].relation, input });
    } finally {
      db.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}

async function configured<Q>(config: BuildConfig<Q>) {
  const { indexes, columns, destination, check, outDir } = config;
  if (
    !outDir?.trim() ||
    (!Object.keys(indexes).length && !Object.keys(config.auxiliary ?? {}).length)
  )
    throw Error("missing output or indexes");
  if (check && !check.inputs?.length) throw Error("missing search inputs");
  const { tables: planned, assets } = splitIndexes(indexes);
  const tables = (config.planner?.plan ?? plan)(planned, config.auxiliary);
  return withSource(
    config,
    async ({ db, schema, relation, input }) => {
      const available = new Set(Object.keys(input.tables));
      if (input.unnamed)
        for (const name of Object.keys(config.auxiliary ?? {})) available.add(name);
      const table = (name: string) => {
        if (!Object.hasOwn(input.tables, name)) throw Error("Missing source table " + name);
        return input.tables[name].relation;
      };
      return await buildTables(db, tables, schema, outDir, input.version, input.createdAt ?? null, {
        destination,
        assets,
        logical: (config.planner?.schemas ?? readPlanner.schemas)(
          tables,
          contracts(planned, config.auxiliary),
        ),
        available,
        format: config.format,
        sourceBytes:
          Object.keys(input.tables).length === 1 ? input.tables[input.primary].bytes : undefined,
        planner: config.planner?.write,
        overrides: config.tables,
        columns,
        async prepare(selected) {
          const rows = "sdb_source";
          await db.run(`create or replace temp table ${rows} as select * from ${relation}`);
          const checked = new Set<LogicalSchema>();
          for (const [name, index] of Object.entries(indexes)) {
            if (index.logical && !checked.has(index.logical)) {
              await verifySource(db, rows, config.table ?? name, index.logical);
              checked.add(index.logical);
            }
          }
          const extra: Record<string, string> = {};
          for (const [name, t] of Object.entries(config.auxiliary ?? {})) {
            if (!Object.hasOwn(selected, name)) continue;
            const primary = input.unnamed || name === input.primary;
            if (primary) extra[name] = rows;
            const { logical } = t;
            if (logical && !(primary && checked.has(logical))) {
              await verifySource(db, primary ? rows : table(name), name, logical);
              if (primary) checked.add(logical);
            }
          }
          let documents: number | undefined;
          if (config.documents) {
            const result = await db.runAndReadAll(
              `select count(*) from ${table(config.documents)}`,
            );
            documents = Number(result.value(0, 0));
          }
          const prepared = await prepareIndexes(
            db,
            planned,
            rows,
            documents,
            input.unnamed ? undefined : input.primary,
          );
          // Bind other snapshot relations by name for the planner. A search can
          // also use a secondary table without creating a new relation.
          for (const name of Object.keys(selected)) {
            if (
              Object.hasOwn(prepared, name) ||
              Object.hasOwn(extra, name) ||
              !Object.hasOwn(input.tables, name)
            )
              continue;
            const view = "__sdb_input_" + identifier(name);
            await db.run(`create or replace temp view "${view}" as select * from ${table(name)}`);
            extra[name] = view;
          }
          return { ...extra, ...prepared };
        },
        replay: check
          ? (dir, unlimited) =>
              checkSearch(
                unlimited ? { ...check, reference: null } : check,
                dir,
                tables,
                {
                  indexes,
                  auxiliary: config.auxiliary,
                  queries: config.queries,
                  planner: config.planner,
                },
                destination,
                columns,
                config.planner?.verify,
                unlimited,
              )
          : undefined,
      });
    },
    [...Object.keys(tables), ...(config.documents ? [config.documents] : [])],
  );
}

// Replay configured queries against the existing output without resolving the source or writing.
export async function check<Q>(config: BuildConfig<Q>) {
  const { check, outDir, indexes, auxiliary, destination, columns } = config;
  if (!check || !check.inputs?.length) throw Error("missing search inputs");
  if (!outDir?.trim()) throw Error("missing output");
  await checkSearch(
    check,
    resolve(outDir, prefix(destination)),
    (config.planner?.plan ?? plan)(splitIndexes(indexes).tables, auxiliary),
    { indexes, auxiliary, queries: config.queries, planner: config.planner },
    destination,
    columns,
    config.planner?.verify,
  );
}
