import { checkSettings } from "../../../core/settings.js";
import { table } from "../../../core/logical.js";
import {
  callOf,
  type EnginePlugin,
  type PluginInput,
  type PluginOutput,
  type PluginSettings,
  type SearchSetting,
} from "../../../core/plugin.js";
import * as client from "./client.js";

export type SqliteOptions<K extends string = string> = {
  /** Columns of each index, such as [["kind"], ["city", "year"]]. Queries on other columns read the whole table. */
  indexes?: readonly (readonly NoInfer<K>[])[];
};
export type SqliteSetting<K = string> = { indexes: readonly (readonly string[])[] } & SearchSetting<K>;

const module = "static-db-builder/engine/sqlite/client";
const enginePlugin: EnginePlugin = { name: "sqlite", validate, compile };

/**
 * The table as a SQLite file that the app queries with SQL, reading only the pages a query needs.
 * Experimental: the settings can change in any release.
 */
export const sqlite = <K extends string>(options: SqliteOptions<K> = {}): SqliteSetting<K> => {
  checkSettings("sqlite()", options, ["indexes"]);
  return {
    plugin: enginePlugin,
    code: callOf("static-db-builder/engine/sqlite", "sqlite", options),
    indexes: options.indexes ?? [],
  };
};

function validate({ queries }: PluginSettings) {
  for (const id of Object.keys(queries))
    throw Error(`queries.${id}: put sqlite() in indexes, under a table`);
}

async function compile({ tables, reference, use }: PluginInput): Promise<PluginOutput> {
  const indexes: PluginOutput["indexes"] = Object.create(null);
  const code: Record<string, string> = Object.create(null);
  const sqlite = use(module, "sqlite");
  for (const [name, { schema, searches }] of Object.entries(tables)) {
    const group = Object.entries(searches as Record<string, SqliteSetting>);
    if (group.length !== 1) throw Error(`indexes.${name}: declare one sqlite() search for a table`);
    const [[id, setting]] = group;
    for (const column of setting.indexes.flat())
      if (!Object.hasOwn(schema, column))
        throw Error(
          `indexes.${name}.${id}: unknown column ${column}. Found: ${Object.keys(schema).join(", ")}`,
        );
    if (setting.indexes.some((columns) => !columns.length))
      throw Error(`indexes.${name}.${id}: an index needs at least one column`);
    const stored = { [id]: { table: name, indexes: setting.indexes } };
    indexes[name] = client.sqlite(table(schema), stored);
    code[name] = `${sqlite}(${reference(name)}, ${JSON.stringify(stored)})`;
  }
  return { indexes, code: { indexes: code } };
}
