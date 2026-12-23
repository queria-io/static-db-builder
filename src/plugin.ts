import type { EngineBuilder, SearchIndex, SearchQuery } from "./engine.js";
import type { Overrides } from "./planner/write.js";
import { schemaKey, type LogicalSchema, type Table } from "./logical.js";
export {
  separate,
  type Engine,
  type EngineBuilder,
  type OpenContext,
  type SearchIndex,
  type SeparateIndex,
  type WriteContext,
  type Written,
} from "./engine.js";
export type { LogicalSchema } from "./logical.js";

/**
 * Never a value. Type errors about a column list the valid names and this one as a hint.
 * An enum, because editors leave enum members out when they complete a string.
 */
export declare enum RunSdbBuild {
  IfTheDataChanged = "",
}

/**
 * Returned by the search functions used in sdb.config.ts. SDB reads only `plugin`.
 * Every other property belongs to the plugin.
 *
 * A search function that takes column names as NoInfer<K> and returns SearchSetting<K> gets
 * them completed and checked in defineConfig<Rows>().
 */
export type SearchSetting<K = any> = {
  readonly plugin: SearchPlugin;
  /** The call that made this setting, so that sdb benchmark can show how to adopt it. */
  readonly code?: { module: string; name: string; text: string };
  /** For types only. */
  readonly columns?: (name: K) => void;
};

const literal = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(literal).join(", ")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${literal(v)}`);
  return entries.length ? `{ ${entries.join(", ")} }` : "{}";
};
/** Describes a call to a search function, for SearchSetting.code. Drops empty options. */
export function callOf(module: string, name: string, ...args: unknown[]) {
  const texts = args.map(literal).filter((text) => text !== "{}");
  return { module, name, text: `${name}(${texts.join(", ")})` };
}

export type PluginSettings = {
  tables: Record<string, Record<string, SearchSetting>>;
  queries: Record<string, SearchSetting>;
};

export type PluginInput = {
  /** This plugin's searches, by table and search name. */
  tables: Record<string, { schema: LogicalSchema; searches: Record<string, SearchSetting> }>;
  /** Client members that span tables, such as db.sql. */
  queries: Record<string, SearchSetting>;
  /** Layout settings from tables in the config, by file name. */
  overrides?: Overrides;
  /** Code that refers to a table's columns, or to one column, in the generated file. */
  reference(table: string, column?: string): string;
  /** Import a name in the generated file. Returns the name to use in code. */
  use(module: string, name: string): string;
};

/** Every declaration of one plugin names the same engine. */
export type PluginOutput = {
  /** Declarations by table. Each client member holds the plugin's searches by name. */
  indexes: Record<string, SearchIndex>;
  queries?: Record<string, SearchQuery>;
  /** The same declarations as code for the generated file. */
  code: { indexes: Record<string, string>; queries?: Record<string, string> };
  /** Writes the files. Default: call write of every declaration made with separate(). */
  builder?: EngineBuilder;
};

/** A way to store and search tables. It decides the files, how to read them, and its settings. */
export type SearchPlugin = {
  readonly name: string;
  /** Reject settings that are wrong whatever the data is, before the source is read. */
  validate?(input: PluginSettings): void | Promise<void>;
  compile(input: PluginInput): Promise<PluginOutput>;
};

/** Columns of a declared table. */
export const logicalOf = <S extends LogicalSchema>(table: Table<S>): S => table[schemaKey];
