import { checkSettings } from "../../../core/settings.js";
import type { SeparateOutput } from "../../../core/engine.js";
import { table } from "../../../core/logical.js";
import {
  callOf,
  type EnginePlugin,
  type PluginInput,
  type PluginOutput,
  type PluginSettings,
  type SearchSetting,
} from "../../../core/plugin.js";
import { writeArchives, type Columns } from "./build.js";
import * as client from "./client.js";

export type PmtilesOptions<K extends string = string> = {
  /** Column with the path or the URL of each archive. */
  file: NoInfer<K>;
  /** Folder, or its URL, that the paths in file start from. */
  from?: string;
  /** Column with the SHA-256 of each archive. The build stops when a file does not match. */
  sha256?: NoInfer<K>;
  /**
   * Entries that the metadata of every archive must have, such as the name and version of what its
   * tiles contain. The build stops for others. Apps built with other entries do not open the index.
   */
  metadata?: client.Metadata;
};
export type PmtilesSetting<K = string> = { archives: Columns } & SearchSetting<K>;

const module = "static-db-builder/engine/pmtiles/client";
const enginePlugin: EnginePlugin = { name: "pmtiles", validate, compile };

/**
 * PMTiles archives listed in a table, one in each row, opened by the value of the column.
 */
export const pmtiles = <K extends string>(
  name: NoInfer<K>,
  options: PmtilesOptions<K>,
): PmtilesSetting<K> => {
  checkSettings("pmtiles()", options, ["file", "from", "sha256", "metadata"]);
  return {
    plugin: enginePlugin,
    code: callOf("static-db-builder/engine/pmtiles", "pmtiles", name, options),
    archives: { name, ...options },
  };
};

function validate({ queries }: PluginSettings) {
  for (const id of Object.keys(queries))
    throw Error(`queries.${id}: put pmtiles() in indexes, under a table`);
}

async function compile({ tables, reference, use }: PluginInput): Promise<PluginOutput> {
  const indexes: PluginOutput["indexes"] = Object.create(null);
  const code: Record<string, string> = Object.create(null);
  const pmtiles = use(module, "pmtiles");
  for (const [name, { schema, searches }] of Object.entries(tables)) {
    const group = Object.entries(searches as Record<string, PmtilesSetting>);
    for (const [id, { archives }] of group)
      for (const column of [archives.name, archives.file, archives.sha256]) {
        if (column === undefined) continue;
        const label = `indexes.${name}.${id}`;
        if (!Object.hasOwn(schema, column))
          throw Error(`${label}: unknown column ${column}. Found: ${Object.keys(schema).join(", ")}`);
        if (schema[column].kind !== "text")
          throw Error(`${label}: ${column} is ${schema[column].kind}, expected text`);
      }
    const keys = Object.fromEntries(
      group.map(([id, { archives: { name, metadata } }]) => [
        id,
        { name, ...(metadata && { metadata }) },
      ]),
    );
    indexes[name] = {
      ...client.pmtiles(table(schema), keys),
      async write(context: SeparateOutput): Promise<client.Layout> {
        if (!context.limits.range)
          throw Error(
            `indexes.${name}: pmtiles() needs a host that serves byte ranges, such as r2() or s3()`,
          );
        const layout: client.Layout = {};
        for (const [id, { archives }] of group) layout[id] = await writeArchives(context, archives);
        return layout;
      },
    } as PluginOutput["indexes"][string];
    code[name] = `${pmtiles}(${reference(name)}, ${JSON.stringify(keys)})`;
  }
  return { indexes, code: { indexes: code } };
}
