import { checkSettings } from "../../../core/settings.js";
import { table } from "../../../core/logical.js";
import {
  callOf,
  type Alternative,
  type AlternativesInput,
  type EnginePlugin,
  type PluginInput,
  type PluginOutput,
  type PluginSettings,
  type SearchSetting,
} from "../../../core/plugin.js";
import * as client from "./client.js";

export type SstableSetting<K = string> = { column: string; zstdLevel?: number } & SearchSetting<K>;

const module = "static-db-builder/engine/sstable/client";
/** For tools that work with plugins directly, such as sdb optimize. */
export const enginePlugin: EnginePlugin = { name: "sstable", validate, compile, alternatives };

/**
 * Rows whose column equals the value, read from one file sorted by the column.
 * Experimental: the file format can change in any release.
 */
export const exact = <K extends string>(
  column: NoInfer<K>,
  options: { zstdLevel?: number } = {},
): SstableSetting<K> => {
  checkSettings("exact() of static-db-builder/engine/sstable", options, ["zstdLevel"]);
  const { zstdLevel } = options;
  if (zstdLevel !== undefined && (!Number.isInteger(zstdLevel) || zstdLevel < 1 || zstdLevel > 19))
    throw Error("sstable exact(): zstdLevel must be an integer from 1 to 19");
  return {
    plugin: enginePlugin,
    code: callOf("static-db-builder/engine/sstable", "exact", column, options),
    zstdLevel,
    returns: "exact:" + column,
    column,
  };
};

/** Offers exact() in place of the same search of another engine, where the host serves ranges. */
function alternatives({ searches, host }: AlternativesInput): Alternative[] {
  if (!host.range) return [];
  return Object.entries(searches).flatMap(([table, group]) =>
    Object.entries(group).flatMap(([id, setting]) => {
      const column = /^exact:(.+)$/.exec(setting.returns ?? "")?.[1];
      if (column === undefined || setting.plugin === enginePlugin) return [];
      return [
        {
          of: `indexes.${table}.${id}`,
          name: `${table}.${id}-sstable`,
          about: "one file sorted by key, read by byte range: few files to write on each update",
          searches: { [table]: { [id]: exact(column) } },
        },
      ];
    }),
  );
}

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
      Object.fromEntries(group.map(([id, setting]) => [id, setting.zstdLevel])),
    );
    code[name] = [
      `${sstable}(${reference(name)}, {`,
      ...group.map(([id, { column }]) => `  ${id}: ${reference(name, column)},`),
      "})",
    ].join("\n");
  }
  return { indexes, code: { indexes: code } };
}
