import type { SearchCheck } from "./queries.js";
import type { RunSdbBuild, SearchSetting } from "./plugin.js";
import type { SourcePlugin } from "./sources/source.js";
import type { Overrides } from "./planner/write.js";
import type { Target } from "./target.js";
export type { TargetPlugin } from "./target.js";
export { csv, parquet } from "./sources/files.js";
export { fdl } from "./sources/fdl.js";
export { httpPublished } from "./queries.js";
export type { SearchPlugin, SearchSetting } from "./plugin.js";

type AnyRows = Record<string, any>;
type Indexes<R extends AnyRows> = string extends keyof R
  ? Record<string, Record<string, SearchSetting>>
  : {
      [T in keyof R]?: Record<string, SearchSetting<(keyof R[T] & string) | RunSdbBuild>>;
    };

/**
 * Checks and completes column names in sdb.config.ts. Pass Rows from the generated file:
 * defineConfig<Rows>({ ... }). The generated file appears after the first sdb build.
 */
export const defineConfig = <R extends AnyRows = AnyRows, Q = unknown>(
  config: Config<Q, R>,
): Config<Q, R> => config;

export type Config<Q = unknown, R extends AnyRows = AnyRows> = {
  source: SourcePlugin;
  /** Catalog schema that holds the tables. Default "main". */
  schema?: string;
  /** Searches by table name. A single unnamed file can take any name. */
  indexes: Indexes<R>;
  /** Client members that span tables, by name. */
  queries?: Record<string, SearchSetting>;
  /** Columns to publish, by table. Default: every column. */
  select?: Record<string, readonly string[]>;
  /** Directory served by the site. Default "./public". */
  outDir?: string;
  /** Generated TypeScript for the app. Default "./src/sdb.generated.ts". */
  output?: string;
  /** Where the files are served from. Default: Workers static assets under data/. */
  target?: { host: Target["host"]; path?: string; manifest?: string };
  tables?: Overrides;
  // The client type depends on the generated file, so check.answer annotates its db.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  check?: SearchCheck<Q, any, any> | false;
};
