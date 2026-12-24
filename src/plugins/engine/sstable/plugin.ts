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

export type SstableSetting<K = string> = { column: string } & SearchSetting<K>;

const module = "static-db-builder/engine/sstable/client";
const plugin: EnginePlugin = { name: "sstable", validate, compile };

/**
 * Rows whose column equals the value, read from one file sorted by the column.
 * Experimental: the file format can change in any release.
 */
export const exact = <K extends string>(column: NoInfer<K>): SstableSetting<K> => ({
  plugin,
  code: callOf("static-db-builder/engine/sstable", "exact", column),
  column,
});

function validate({ queries }: PluginSettings) {
  for (const id of Object.keys(queries))
    throw Error(`queries.${id}: put exact() in indexes, under a table`);
}

async function compile({ tables, reference, use }: PluginInput): Promise<PluginOutput> {
  const indexes: PluginOutput["indexes"] = Object.create(null);
  const code: Record<string, string> = Object.create(null);
  const sstable = use(module, "sstable");
  for (const [name, { schema, searches }] of Object.entries(tables)) {
    const columns = table(schema);
    const group = Object.entries(searches as Record<string, SstableSetting>);
    for (const [id, { column }] of group) {
      const label = `indexes.${name}.${id}`;
      if (!Object.hasOwn(schema, column))
        throw Error(`${label}: unknown column ${column}. Found: ${Object.keys(schema).join(", ")}`);
      if (!["text", "integer", "bigint"].includes(schema[column].kind))
        throw Error(`${label}: ${column} is ${schema[column].kind}, expected text, integer or bigint`);
    }
    indexes[name] = client.sstable(
      columns,
      Object.fromEntries(group.map(([id, { column }]) => [id, columns[column] as never])),
    );
    code[name] = [
      `${sstable}(${reference(name)}, {`,
      ...group.map(([id, { column }]) => `  ${id}: ${reference(name, column)},`),
      "})",
    ].join("\n");
  }
  return { indexes, code: { indexes: code } };
}
