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

export type GridOptions<K extends string = string> = {
  /** Columns with the position of the row on each axis: whole numbers from 0, such as ["y", "x"]. */
  axes: readonly NoInfer<K>[];
  /** Cells in one file on each axis. Without it, the build measures the values and chooses. */
  chunks?: readonly number[];
  /** Cells that one read may return. Default 4,194,304, which is 16 MiB. */
  maxCells?: number;
};
export type ZarrSetting<K = string> = { grid: client.Grid } & SearchSetting<K>;

const module = "static-db-builder/engine/zarr/client";
const enginePlugin: EnginePlugin = { name: "zarr", validate, compile };

/**
 * The values of a column as an array, read by ranges of positions. Each row gives one cell.
 * Experimental: the settings can change in any release.
 */
export const grid = <K extends string>(value: NoInfer<K>, options: GridOptions<K>): ZarrSetting<K> => {
  checkSettings("grid()", options, ["axes", "chunks", "maxCells"]);
  return {
    plugin: enginePlugin,
    code: callOf("static-db-builder/engine/zarr", "grid", value, options),
    grid: {
      value,
      axes: options.axes,
      ...(options.chunks && { chunks: options.chunks }),
      maxCells: options.maxCells ?? 4 * 1024 * 1024,
    },
  };
};

function validate({ queries }: PluginSettings) {
  for (const id of Object.keys(queries))
    throw Error(`queries.${id}: put grid() in indexes, under a table`);
}

async function compile({ tables, reference, use }: PluginInput): Promise<PluginOutput> {
  const indexes: PluginOutput["indexes"] = Object.create(null);
  const code: Record<string, string> = Object.create(null);
  const zarr = use(module, "zarr");
  for (const [name, { schema, searches }] of Object.entries(tables)) {
    const group = Object.entries(searches as Record<string, ZarrSetting>);
    for (const [id, { grid }] of group) {
      const label = `indexes.${name}.${id}`;
      const expect = (column: string, kinds: string[]) => {
        if (!Object.hasOwn(schema, column))
          throw Error(`${label}: unknown column ${column}. Found: ${Object.keys(schema).join(", ")}`);
        if (!kinds.includes(schema[column].kind))
          throw Error(`${label}: ${column} is ${schema[column].kind}, expected ${kinds.join(" or ")}`);
      };
      expect(grid.value, ["real", "integer"]);
      if (!grid.axes.length) throw Error(`${label}: axes needs at least one column`);
      for (const axis of grid.axes) expect(axis, ["integer"]);
      if (
        grid.chunks &&
        (grid.chunks.length !== grid.axes.length ||
          !grid.chunks.every((n) => Number.isSafeInteger(n) && n >= 1))
      )
        throw Error(`${label}: chunks needs one positive whole number for each axis`);
      if (!Number.isSafeInteger(grid.maxCells) || grid.maxCells < 1)
        throw Error(`${label}: maxCells needs a positive whole number`);
    }
    const grids = Object.fromEntries(group.map(([id, { grid }]) => [id, grid]));
    indexes[name] = client.zarr(table(schema), grids);
    code[name] = `${zarr}(${reference(name)}, ${JSON.stringify(grids)})`;
  }
  return { indexes, code: { indexes: code } };
}
