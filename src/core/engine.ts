import { SdbError } from "./errors.js";
import type { DuckDBConnection } from "@duckdb/node-api";
import type { Sample } from "./check.js";
import type { LogicalSchema } from "./logical.js";
import type { limitsOf } from "./limits.js";
import type { Destination } from "./host.js";

/** Reads one part of a file. */
export type RangeFiles = (path: string, offset: number, length: number) => Promise<ArrayBuffer>;

/** Everything an engine gets in the app. Paths are relative to the engine's own directory. */
export type OpenContext = {
  /** The destination, with path set to the engine's own directory. */
  destination: Destination;
  /** What the engine returned when it wrote the index. */
  metadata: Promise<unknown>;
  /** Whether metadata is at hand without a request. */
  ready: boolean;
  /** Names the engine asked to read early, when the release pointer listed them. */
  preload?: ReadonlySet<string>;
  files(path: string, signal?: AbortSignal): Promise<ArrayBuffer | null>;
  range?: RangeFiles;
  /**
   * The value of load, which runs once per client, or once per version when the app passes memory
   * to createClient. Use it for a file that every search needs.
   */
  remember<T>(key: string, load: () => Promise<T>): Promise<T>;
  /** Whether the app passed memory. Reading a file early for one search then rarely pays off. */
  shared?: boolean;
  /** Absolute URL of the engine's directory, for engines that load their own files. */
  baseURL?: string;
};

/**
 * Reads the files a plugin wrote. It opens all its searches at once, so they can share files.
 * The build keeps its counterpart, EngineBuilder, out of the app's code.
 */
export type Engine = {
  readonly name: string;
  /** Raise when older readers cannot read new files. */
  readonly format: number;
  open(
    // Declarations belong to the engine, so only it knows their type.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    indexes: Record<string, any>,
    context: OpenContext,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    queries: Record<string, any>,
  ): Promise<{ indexes: Record<string, unknown>; queries?: Record<string, unknown> }>;
};

/** Searches over one table. The client member is what bind returns. */
export type SearchIndex = {
  engine: Engine;
  logical?: LogicalSchema;
  bind(...args: never[]): unknown;
};
/** A client member that spans tables. */
export type SearchQuery = { engine: Engine; client(...args: never[]): unknown };

export type Limits = ReturnType<typeof limitsOf>;
export type WriteContext = {
  /** An empty directory owned by the engine. */
  out: string;
  /** For work files. Removed after the build. */
  temp: string;
  /** Rows of a table, as a relation name. */
  rows(table: string): string;
  /** Relations that rows returns and that are already copied to the build, in a fixed order. */
  copied?: ReadonlySet<string>;
  /** Files already used from limits.maxFiles, including the manifest. */
  usedFiles: number;
  /** Check every written row. */
  verify: boolean;
};
export type Written = {
  /** Goes into the manifest. Called after every file has been inspected. */
  metadata(): object;
  /** Check a file and return the group it is counted in. Default: accept every file. */
  inspect?(path: string, data: Uint8Array): string;
  /** Files of a known size that inspect does not see. */
  expected?: Record<string, number>;
  count?: number;
  /** Names passed to open as preload. */
  preload?: readonly string[];
  /** Files reduced to stay within the limit, by name. */
  constrained?: Record<string, { requested: number; planned: number }>;
  /** Added to the build summary. */
  details?: object;
  checked?: object;
  verifyMs?: number;
};
/** Writes the files of one engine. */
export type EngineBuilder = {
  /** Divides up the files that other engines leave, so it writes after them. */
  adjustsFiles?: boolean;
  start(setup: {
    db: DuckDBConnection;
    destination: Destination;
    version: string;
    limits: Limits;
    sourceBytes?: number;
  }): Promise<(context: WriteContext) => Promise<Written>>;
  /** Compare the declarations with an existing index. */
  verify?(metadata: unknown, destination: Destination, candidate?: unknown): void;
  /** Paths read before the first search, or null when nothing is read early. */
  startup?(metadata: unknown, destination: Destination): string[] | null;
  /**
   * Limits on growth from the published index, used when this is the only engine. Return false
   * for the default: every query within limits.maxReadBytes and check.compare.maxGrowth.
   */
  compare?(base: Sample[] | null, trial: Sample[], sentinels: number[], growth?: number): boolean;
};

type Group = {
  engine: Engine;
  indexes: Record<string, SearchIndex>;
  queries: Record<string, SearchQuery>;
};
export type Entry = SearchIndex | readonly SearchIndex[];

/** One table can use several engines. */
export const entriesOf = (indexes: Record<string, object>) =>
  Object.entries(indexes).flatMap(([name, value]) =>
    (Array.isArray(value) ? value : [value]).map((index) => [name, index as SearchIndex] as const),
  );

/** Declarations by engine. fallback opens declarations that name no engine. */
export function byEngine(
  indexes: Record<string, object>,
  queries: Record<string, object> = {},
  fallback?: Engine,
) {
  const groups = new Map<string, Group>();
  const groupOf = (name: string, declared: { engine?: Engine }) => {
    const own = declared.engine;
    const use = !own || own.name === fallback?.name ? fallback : own;
    if (typeof use?.open !== "function")
      throw Error(
        `${name} names no search engine. Declare tables with a plugin, such as parquet(table, indexes)`,
      );
    const group = groups.get(use.name) ?? {
      engine: use,
      indexes: Object.create(null),
      queries: Object.create(null),
    };
    groups.set(use.name, group);
    return group;
  };
  for (const [name, index] of entriesOf(indexes)) {
    const group = groupOf(name, index);
    if (Object.hasOwn(group.indexes, name))
      throw Error(`Declare the searches of ${group.engine.name} for ${name} together`);
    group.indexes[name] = index;
  }
  for (const [name, query] of Object.entries(queries))
    groupOf(name, query).queries[name] = query as SearchQuery;
  return groups;
}

/** The destination as one engine sees it. */
export const destinationOf = <T extends { path: string }>(destination: T, engine: string): T => ({
  ...destination,
  path: destination.path + "/" + engineName(engine),
});
export function engineName(name: string) {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw Error("invalid engine name " + name);
  return name;
}

/** A declaration whose files are not shared with other tables. See separate(). */
export interface SeparateIndex<Client = unknown> extends SearchIndex {
  logical: LogicalSchema;
  /** Settings that the files depend on. A client with other settings does not open them. */
  contract?: unknown;
  /** Writes files under out. The returned object is passed to bind as layout. */
  write(context: SeparateOutput): Promise<void | Record<string, unknown>>;
  /** Compare what write returned for a published index and for the new one. */
  verify?(published: Record<string, unknown>, next: Record<string, unknown>): void;
  bind(context: SeparateFiles): Client;
}
export type SeparateOutput = {
  db: DuckDBConnection;
  rows: string;
  out: string;
  /** maxFiles is the number of files still available to this declaration. */
  limits: Pick<Limits, "maxReadBytes" | "maxFile" | "maxFiles" | "range">;
};
export type SeparateFiles = Pick<OpenContext, "files" | "range" | "baseURL" | "remember"> & {
  /** The name of the table in the config. */
  name: string;
  /** Lives as long as the client. The tables of the engine share it. */
  shared: Map<string, unknown>;
  layout?: Record<string, unknown>;
};
export type SeparateMetadata = Record<
  string,
  { logical: LogicalSchema; contract?: unknown; layout?: Record<string, unknown> }
>;
export const contractOf = ({ logical, contract }: SeparateIndex) => ({ logical, contract });

async function openSeparate(indexes: Record<string, SeparateIndex>, context: OpenContext) {
  const metadata = (await context.metadata) as SeparateMetadata;
  const { range, baseURL } = context;
  const opened: Record<string, unknown> = Object.create(null);
  const shared = new Map<string, unknown>();
  for (const [name, index] of Object.entries(indexes)) {
    const { layout, ...contract } = metadata[name] ?? {};
    if (JSON.stringify(contract) !== JSON.stringify(contractOf(index)))
      throw new SdbError("SDB_INCOMPATIBLE_INDEX", "incompatible engine declaration " + name);
    opened[name] = index.bind({
      name,
      shared,
      layout,
      files: (path) => context.files(name + "/" + path),
      range: range && ((path, offset, length) => range(name + "/" + path, offset, length)),
      baseURL: baseURL && new URL(name + "/", baseURL).href,
      remember: (key, load) => context.remember(name + "/" + key, load),
    });
  }
  return { indexes: opened };
}

/** An engine that keeps the files of each table in its own directory. */
export const separate = (name: string, format = 1): Engine => ({
  name: engineName(name),
  format,
  open: openSeparate,
});
