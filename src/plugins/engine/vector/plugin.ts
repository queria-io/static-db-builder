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

export type NearestOptions = {
  /** How distance is measured. Default "cosine". */
  metric?: client.Metric;
};
export type VectorSetting<K = string> = { nearest: client.Nearest } & SearchSetting<K>;

const module = "static-db-builder/engine/vector/client";
const enginePlugin: EnginePlugin = { name: "vector", validate, compile };

/**
 * Rows whose vector in the column is nearest to a given vector. The column is a list of real with
 * the same length in every row. Experimental: the file format can change in any release.
 */
export const nearest = <K extends string>(
  column: NoInfer<K>,
  options: NearestOptions = {},
): VectorSetting<K> => {
  checkSettings("nearest()", options, ["metric"]);
  return {
    plugin: enginePlugin,
    code: callOf("static-db-builder/engine/vector", "nearest", column, options),
    nearest: { column, metric: options.metric ?? "cosine" },
  };
};

function validate({ queries }: PluginSettings) {
  for (const id of Object.keys(queries))
    throw Error(`queries.${id}: put nearest() in indexes, under a table`);
}

async function compile({ tables, reference, use }: PluginInput): Promise<PluginOutput> {
  const indexes: PluginOutput["indexes"] = Object.create(null);
  const code: Record<string, string> = Object.create(null);
  const vector = use(module, "vector");
  for (const [name, { schema, searches }] of Object.entries(tables)) {
    const columns = table(schema);
    const group = Object.entries(searches as Record<string, VectorSetting>);
    for (const [id, { nearest }] of group) {
      const label = `indexes.${name}.${id}`;
      const { column, metric } = nearest;
      if (!Object.hasOwn(schema, column))
        throw Error(`${label}: unknown column ${column}. Found: ${Object.keys(schema).join(", ")}`);
      const type = schema[column];
      if (type.kind !== "list" || type.element.kind !== "real")
        throw Error(`${label}: ${column} is ${type.kind}, expected a list of real`);
      if (!["cosine", "euclidean"].includes(metric))
        throw Error(`${label}: metric is ${metric}, expected cosine or euclidean`);
    }
    indexes[name] = client.vector(
      columns,
      Object.fromEntries(
        group.map(([id, { nearest }]) => [
          id,
          { column: columns[nearest.column] as never, metric: nearest.metric },
        ]),
      ),
    );
    code[name] = [
      `${vector}(${reference(name)}, {`,
      ...group.map(
        ([id, { nearest }]) =>
          `  ${id}: { column: ${reference(name, nearest.column)}, metric: ${JSON.stringify(nearest.metric)} },`,
      ),
      "})",
    ].join("\n");
  }
  return { indexes, code: { indexes: code } };
}
