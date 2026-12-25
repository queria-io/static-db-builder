import type { EngineBuilder, SearchIndex, SearchQuery } from "./engine.js";
import type { Overrides } from "./overrides.js";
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

/** A call in the config, and the imports it needs. */
export type SettingCode = {
  module: string;
  name: string;
  text: string;
  /** Imports for calls among the arguments. */
  uses?: readonly { module: string; name: string }[];
};

/**
 * Returned by the search functions used in sdb.config.ts. SDB reads only `plugin`.
 * Every other property belongs to the plugin.
 *
 * A search function that takes column names as NoInfer<K> and returns SearchSetting<K> gets
 * them completed and checked in defineConfig<Rows>().
 */
export type SearchSetting<K = any> = {
  readonly plugin: EnginePlugin;
  /** The call that made this setting, so that sdb benchmark can show how to adopt it. */
  readonly code?: SettingCode | undefined;
  /**
   * Names what the search returns. Settings with the same text return the same rows for the same
   * call, whichever engine made them, so sdb optimize can try one in place of the other.
   */
  readonly returns?: string | undefined;
  /** For types only. */
  readonly columns?: (name: K) => void;
};

/** Other settings that keep every answer, for sdb optimize to measure. */
export type Alternative = {
  name: string;
  /** What it trades, in one line. */
  about: string;
  /**
   * The search it belongs to, such as "indexes.items.byId". Alternatives of one search are not
   * combined with each other. Default: the searches and files it changes.
   */
  of?: string;
  /** Searches to replace, by table and name. */
  searches?: Record<string, Record<string, SearchSetting>>;
  /** Layout settings to add under tables in the config, by file name. */
  tables?: Overrides;
  /**
   * Set when the index files stay byte for byte the same and only the client reads them
   * differently. sdb optimize then measures on the files it already built instead of building again.
   */
  sameFiles?: boolean;
};
export type AlternativesInput = {
  /** Every search in the config, by table and name. Those of other plugins are included. */
  searches: Record<string, Record<string, SearchSetting>>;
  /** What the builder of this plugin returned as details for the current settings. */
  built?: unknown;
  /** Layout settings already in the config. */
  overrides?: Overrides;
  host: { range: boolean; maxFiles: number; maxFile: number };
};

const isCode = (value: unknown): value is SettingCode =>
  ["module", "name", "text"].every(
    (key) => typeof (value as Record<string, unknown> | undefined)?.[key] === "string",
  );

/** Source text of plain data. Throws for values that cannot be written as a literal. */
const literal = (value: unknown, uses: { module: string; name: string }[]): string => {
  if (typeof value === "bigint") return `${value}n`;
  if (value === undefined) return "undefined";
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) return `[${value.map((item) => literal(item, uses)).join(", ")}]`;
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype)
    throw TypeError("not plain data");
  const { code } = value as { code?: unknown };
  if (isCode(code)) {
    uses.push({ module: code.module, name: code.name }, ...(code.uses ?? []));
    return code.text;
  }
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .map(
      ([k, v]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${literal(v, uses)}`,
    );
  return entries.length ? `{ ${entries.join(", ")} }` : "{}";
};
/**
 * Describes a call to a search function, for SearchSetting.code. Drops empty options at the end.
 * An argument that has code of its own, such as japanese(), is written as that call.
 * Returns undefined when an argument is not plain data, such as a function.
 */
export function callOf(module: string, name: string, ...args: unknown[]): SettingCode | undefined {
  try {
    const uses: { module: string; name: string }[] = [];
    const texts = args.map((arg) => literal(arg, uses));
    while (["{}", "undefined"].includes(texts.at(-1)!)) texts.pop();
    const text = `${name}(${texts.join(", ")})`;
    return { module, name, text, ...(uses.length ? { uses } : {}) };
  } catch {
    return undefined;
  }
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
  /**
   * Versions of rules that decide answers and can change with an update of the package, by name.
   * The next build stops when a version changed, until sdb build --update accepts it.
   */
  rules?: Record<string, number>;
  /** Writes the files. Default: call write of every declaration made with separate(). */
  builder?: EngineBuilder;
};

/** A way to store and search tables. It decides the files, how to read them, and its settings. */
export type EnginePlugin = {
  readonly name: string;
  /** Reject settings that are wrong whatever the data is, before the source is read. */
  validate?(input: PluginSettings): void | Promise<void>;
  compile(input: PluginInput): Promise<PluginOutput>;
  /**
   * Settings that should return the same rows as the current ones. The core builds each one,
   * compares its answers with the current settings, and measures it. A plugin can offer its own
   * search in place of one from another plugin when both have the same returns.
   */
  alternatives?(input: AlternativesInput): Alternative[];
};

/** Columns of a declared table. */
export const logicalOf = <S extends LogicalSchema>(table: Table<S>): S => table[schemaKey];
