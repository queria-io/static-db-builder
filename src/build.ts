import type { DuckDBConnection } from "@duckdb/node-api";
import { contracts } from "./contracts.js";
import {
  byEngine,
  type EngineBuilder,
  type SearchIndex,
  type SearchQuery,
  type SeparateIndex,
} from "./engine.js";
import type { LogicalSchema } from "./logical.js";
import { parquetBuilder } from "./parquet-build.js";
import { parquetEngine, type Binding } from "./parquet-client.js";
import { identifier } from "./planner/layout.js";
import { readPlanner, type Planner, type Tables, type Target } from "./planner/plan.js";
import { defaultPlanner as write, type Overrides, type WritePlanner } from "./planner/write.js";
import { prepareIndexes, type BuildIndex } from "./prepare.js";
import type { Check } from "./queries.js";
import { release, type EngineBuild } from "./release.js";
import { buildOn, checkOutput, withSource, type Build, type Context } from "./run.js";
import { separateBuilder } from "./separate-build.js";
import { verifySource } from "./source-schema.js";
import type { SourceConfig } from "./sources/source.js";

export const defaultPlanner = { ...readPlanner, write };
export type { WritePlanner } from "./planner/write.js";
export type { EngineBuild } from "./release.js";
export { buildProject } from "./project.js";
export type { Config } from "./config.js";
export type { BuildIndex, PrepareContext } from "./prepare.js";
export type { Check, SearchCheck, Published } from "./queries.js";
export { httpPublished } from "./queries.js";
export { describe as describeSource } from "./source-schema.js";
export { fdl } from "./sources/fdl.js";
export { csv, parquet } from "./sources/files.js";
export type { Source, SourcePlugin, SourceSnapshot, SourceTable } from "./sources/source.js";

type Columns = Record<string, readonly (readonly string[])[]>;
type Declared = (BuildIndex & { logical?: LogicalSchema }) | (SearchIndex & { write: unknown });
export type BuildConfig<Q> = {
  indexes: Record<string, Declared | readonly Declared[]>;
  tables?: Overrides;
  planner?: Planner & { write?: WritePlanner };
  destination: Target;
  outDir: string;
  /** Combined searches for the client, such as exactThenText. Used by check. */
  queries?: Record<string, SearchQuery | { client(...args: never[]): unknown }>;
  // The client type depends on the declarations, so check.answer annotates its db.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  check?: Check<Q, any, any> | false;
  auxiliary?: Tables;
  columns?: Columns;
} & SourceConfig;

/** Declarations in code. Without an engine of their own, they are Parquet tables. */
function compile<Q>(
  config: BuildConfig<Q>,
  context?: Context,
): { build: Build<Q>; tables: Tables } {
  const { auxiliary, indexes, queries = {}, planner, tables: overrides, columns } = config;
  const fallback = parquetEngine({ auxiliary, planner: { ...readPlanner, ...planner } });
  const groups = byEngine(indexes, queries, fallback);
  const engines: EngineBuild[] = [];
  const declared = (groups.get(fallback.name)?.indexes ?? {}) as unknown as Record<
    string,
    BuildIndex & Binding
  >;
  const { plan, schemas } = { ...readPlanner, ...planner };
  const tables = plan(declared, auxiliary);
  if (Object.keys(tables).length)
    engines.push({
      engine: fallback,
      builder: parquetBuilder({
        tables,
        logical: schemas(tables, contracts(declared, auxiliary)),
        planner,
        overrides,
        columns,
        schema: context?.schema,
        ...(context && {
          available: () => {
            const { input } = context;
            const names = new Set(Object.keys(input.tables));
            if (input.unnamed) for (const name of Object.keys(auxiliary ?? {})) names.add(name);
            return names;
          },
          prepare: ({ tables, rows }) => prepare(config, context, declared, tables, rows("")),
        }),
      }),
    });
  for (const { engine, indexes } of groups.values())
    if (engine !== fallback)
      engines.push({
        engine,
        builder: separateBuilder(indexes as Record<string, SeparateIndex>),
      });
  if (!engines.length) throw Error("missing output or indexes");
  return {
    build: {
      ...config,
      queries,
      engines,
      // Opened even when only auxiliary tables use it, so leave it out when none do.
      fallback: Object.keys(tables).length ? fallback : undefined,
    },
    tables,
  };
}

async function prepare<Q>(
  config: BuildConfig<Q>,
  { db, input }: Context,
  declared: Record<string, BuildIndex>,
  selected: Tables,
  rows: string,
) {
  const table = (name: string) => {
    if (!Object.hasOwn(input.tables, name)) throw Error("Missing source table " + name);
    return input.tables[name].relation;
  };
  const extra: Record<string, string> = {};
  const checked = new Set(Object.values(declared).map((index) => (index as Declared).logical));
  for (const [name, { logical }] of Object.entries(config.auxiliary ?? {})) {
    if (!Object.hasOwn(selected, name)) continue;
    const primary = input.unnamed || name === input.primary;
    if (primary) extra[name] = rows;
    if (logical && !(primary && checked.has(logical))) {
      await verifySource(db, primary ? rows : table(name), name, logical);
      if (primary) checked.add(logical);
    }
  }
  let documents: number | undefined;
  if (config.documents) {
    const result = await db.runAndReadAll(`select count(*) from ${table(config.documents)}`);
    documents = Number(result.value(0, 0));
  }
  const prepared = await prepareIndexes(
    db,
    declared,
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
}

type TableOptions = Pick<
  Parameters<typeof release>[4],
  "destination" | "sourceBytes" | "replay" | "beforeSwitch" | "report"
> & {
  planner?: WritePlanner;
  logical?: Record<string, LogicalSchema>;
  overrides?: Overrides;
  available?: ReadonlySet<string>;
  prepare?: (selected: Tables) => Promise<Record<string, string>>;
  columns?: Columns;
};
type TableArguments = [
  db: DuckDBConnection,
  tables: Tables,
  schema: string,
  root: string,
  version: string,
  created_at: string | null,
  options: TableOptions,
];

// The caller attaches a read-only catalog as c. Sort expressions come from trusted code.
function buildTables(...[db, tables, schema, root, version, created, options]: TableArguments) {
  const { planner, logical, overrides, available, prepare, columns, ...rest } = options;
  const builder: EngineBuilder = parquetBuilder({
    tables,
    schema,
    logical,
    overrides,
    columns,
    prepare: prepare && (({ tables }) => prepare(tables)),
    planner: planner && { write: planner },
    available: async () =>
      available ??
      new Set(
        (
          await db.runAndReadAll(
            `select table_name from information_schema.tables where table_catalog='c' and table_schema='${identifier(schema)}'`,
          )
        )
          .getRowObjects()
          .map((row) => String(row.table_name)),
      ),
  });
  return release(db, root, version, created, {
    ...rest,
    engines: [{ engine: parquetEngine(), builder }],
    rows: (name) => name,
  });
}

// Keep the existing connection-based API for callers with their own preparation.
export function build<Q>(...args: [BuildConfig<Q>] | TableArguments) {
  if (args.length !== 1) return buildTables(...args);
  const [config] = args;
  const requested = [
    ...Object.keys(compile(config).tables),
    ...(config.documents ? [config.documents] : []),
  ];
  return withSource(
    config,
    (context) => buildOn(context, compile(config, context).build, { table: config.table }),
    requested,
  );
}

export const check = async <Q>(config: BuildConfig<Q>) => checkOutput(compile(config).build);
