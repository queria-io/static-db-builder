import { splitIndexes } from "./engine.js";
import { parquetStorage } from "./parquet-storage.js";
import { readPlanner } from "./planner/plan.js";
import { defaultPlanner as write } from "./planner/write.js";
import { checkOutput, configuredOn, withSource, type BuildConfig } from "./run.js";
import type { TableStorage } from "./storage.js";
import { build as buildTables } from "./tables.js";

export const defaultPlanner = { ...readPlanner, write };
export type { WritePlanner } from "./planner/write.js";
export type { BuildConfig } from "./run.js";
export { buildProject } from "./project.js";
export type { Config } from "./config.js";
export type { BuildIndex, PrepareContext } from "./prepare.js";
export type { SearchCheck, Published } from "./queries.js";
export { httpPublished } from "./queries.js";
export { describe as describeSource } from "./source-schema.js";
export { fdl } from "./sources/fdl.js";
export { csv, parquet } from "./sources/files.js";
export type { Source, SourcePlugin, SourceSnapshot, SourceTable } from "./sources/source.js";

type TableOptions = Parameters<typeof buildTables>[6];
type TableArguments =
  Parameters<typeof buildTables> extends [...infer Rest, TableOptions]
    ? [...Rest, Omit<TableOptions, "planner"> & Partial<Pick<TableOptions, "planner">>]
    : never;

const storageOf = <Q>({ planner }: BuildConfig<Q>): TableStorage => ({
  ...parquetStorage,
  ...planner,
});

// Keep the existing connection-based API for callers with their own preparation.
export function build<Q>(...args: [BuildConfig<Q>] | TableArguments) {
  if (args.length !== 1) {
    const [db, tables, schema, root, version, created, options] = args;
    return buildTables(db, tables, schema, root, version, created, { planner: write, ...options });
  }
  const [config] = args;
  const storage = storageOf(config);
  const tables = storage.plan(splitIndexes(config.indexes).tables, config.auxiliary);
  return withSource(config, (ctx) => configuredOn(ctx, config, storage), [
    ...Object.keys(tables),
    ...(config.documents ? [config.documents] : []),
  ]);
}

export const check = <Q>(config: BuildConfig<Q>) => checkOutput(config, storageOf(config));
