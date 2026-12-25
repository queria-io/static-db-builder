import type { Check } from "./queries.js";
import type { RunSdbBuild, SearchSetting } from "./plugin.js";
import type { SourcePlugin } from "./source.js";
import type { HostPlugin } from "./host.js";
import type { ConfigPlugin } from "./config-plugin.js";
export type { ConfigPlugin, PluginConfig } from "./config-plugin.js";
export type { HostPlugin } from "./host.js";
export { httpPublished } from "./queries.js";
export type { EnginePlugin, SearchSetting } from "./plugin.js";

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
  /** Settings to fill in, such as dataFolder(). The settings written here win. */
  plugins?: readonly ConfigPlugin[];
  /** Required unless a plugin gives it. */
  source?: SourcePlugin;
  /** Catalog schema that holds the tables. Default "main". */
  schema?: string;
  /** Searches by table name. A single unnamed file can take any name. Required unless a plugin gives it. */
  indexes?: Indexes<R>;
  /** Client members that span tables, by name. */
  queries?: Record<string, SearchSetting>;
  /** Columns to publish, by table. Default: every column. */
  select?: Record<string, readonly string[]>;
  /** Generated TypeScript for the app. Default "./src/sdb.generated.ts". */
  output?: string;
  /** Where the index is placed, such as local("./public/sdb") or s3({ ... }). Default: local(). */
  host?: HostPlugin;
  /** Name of the file that describes the index. Default "manifest.json". */
  manifest?: string;
  /**
   * maxReadBytes: the most bytes that one lookup may read. Default 65,536. Raise it for tables
   * whose single rows are larger, such as rows that hold a document or a geometry.
   * buildMemoryBytes: the most memory that DuckDB may use during the build. Default 2 GiB.
   */
  limits?: { maxReadBytes?: number; buildMemoryBytes?: number };
  // The client type depends on the generated file, so check.answer annotates its db.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  check?: Check<Q, any, any> | false;
};
/** The settings to build with, after the plugins and the defaults. */
export type ProjectConfig = Omit<Config, "plugins"> &
  Required<Pick<Config, "source" | "indexes" | "host">>;

export type Metric =
  | "correct"
  | "first"
  | "regressions"
  | "failed"
  | "bytes"
  | "maxBytes"
  | "nextBytes"
  | "reads"
  | "trips"
  | "files"
  | "size";

/** Compares sdb.config.ts with other settings. Put it in benchmarks/<name>.bench.ts. */
export type Benchmark<R extends AnyRows = AnyRows> = {
  /** Runs one case and returns an array of values that identify the results, in order. */
  search(db: any, query: any): readonly unknown[] | Promise<readonly unknown[]>;
  /** expected lists the values to be returned. An empty list expects no result. */
  cases: readonly { query: unknown; expected?: readonly unknown[] }[];
  /**
   * When a case is correct. "contains": every expected value is returned, and others may be too.
   * "set": exactly the expected values, in any order. "order": exactly the expected list.
   * The default is "contains".
   */
  match?: "contains" | "set" | "order";
  /** Searches that replace the ones in sdb.config.ts, by table and name. */
  candidates: Record<string, Indexes<R>>;
  /**
   * How to choose. "current" is the value of the settings in sdb.config.ts.
   * Unless require.failed says otherwise, a candidate cannot fail more searches than those.
   */
  pick?: { require?: Partial<Record<Metric, number | "current">> } & (
    | { minimize: Metric; maximize?: undefined }
    | { maximize: Metric; minimize?: undefined }
  );
};
/** Checks and completes the settings of a benchmark. */
export const defineBenchmark = <R extends AnyRows = AnyRows>(
  benchmark: Benchmark<R>,
): Benchmark<R> => benchmark;

/** Numbers that sdb optimize compares. Smaller is better for all of them. */
export type WorkloadMetric =
  | "response"
  | "compute"
  | "wait"
  | "maxWait"
  | "bytes"
  | "maxBytes"
  | "trips"
  | "reads"
  | "files"
  | "size"
  | "requests"
  | "writes"
  | "cost";

/**
 * What the app does with the index, and what the host charges. sdb optimize measures settings
 * that return the same rows and suggests the best ones. Put it in workloads/<name>.workload.ts.
 */
export type Workload = {
  /** What the app does, by name, such as "open a page by its ID". */
  operations: Record<
    string,
    {
      /** Runs one query and returns an array of values that identify the results, in order. */
      run(db: any, query: any): readonly unknown[] | Promise<readonly unknown[]>;
      queries: readonly unknown[];
      /** How often the app does this, relative to the other operations. Default 1. */
      share?: number;
    }
  >;
  /** How much the index is used. requests, writes and cost need it. */
  usage?: {
    /** Operations in a month, over all of them. */
    searchesPerMonth?: number;
    /** Times a month that a new version is uploaded. */
    updatesPerMonth?: number;
    /** Versions that stay on the host. Default 1. */
    versionsKept?: number;
  };
  /** For wait. Default: 50, and 20,000,000 bytes a second. */
  network?: { latencyMs?: number; bytesPerSecond?: number };
  /** What the host charges, in any currency. free is the amount in a month that costs nothing. */
  prices?: {
    /** For one request that reads a file or a range. */
    read?: number;
    /** For one file written. */
    write?: number;
    /** For one byte stored for a month. */
    storedByte?: number;
    free?: { reads?: number; writes?: number; storedBytes?: number };
  };
  /**
   * How to choose. "current" is the value of the settings in sdb.config.ts. Default: the lowest
   * wait. Settings that change an answer or fail a query are never chosen.
   */
  pick?: {
    minimize: WorkloadMetric;
    require?: Partial<Record<WorkloadMetric, number | "current">>;
  };
};
/** Checks and completes the settings of a workload. */
export const defineWorkload = (workload: Workload): Workload => workload;
