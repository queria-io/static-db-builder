import { table, type LogicalSchema } from "./logical.js";
import type {
  PluginInput,
  PluginOutput,
  PluginSettings,
  SearchPlugin,
  SearchSetting,
} from "./plugin.js";
import { callOf } from "./plugin.js";
import * as client from "./pagefind-client.js";

export type PagefindSettings<C = string> = {
  /** Text columns to search. */
  fields: readonly C[];
  /** Columns returned with each hit. */
  select: readonly C[];
  /** Text columns that can be passed as where when searching. */
  filterBy?: readonly C[];
  /** Language of the text, such as "ja". Decides how Pagefind splits words. */
  language: string;
  /** Weights passed to Pagefind. */
  ranking?: Parameters<typeof client.pagefind>[1]["ranking"];
};
export type PagefindSetting<K = string> = PagefindSettings<K> & SearchSetting<K>;

const module = "static-db-builder/pagefind/client";
const plugin: SearchPlugin = { name: "pagefind", validate, compile };

/** Word search in the browser with Pagefind. Needs the pagefind package to build. */
export const pagefind = <K extends string>(
  settings: PagefindSettings<NoInfer<K>>,
): PagefindSetting<K> => ({
  ...settings,
  plugin,
  code: callOf("static-db-builder/pagefind", "pagefind", settings),
});

function validate({ tables, queries }: PluginSettings) {
  for (const [name, group] of Object.entries(tables))
    for (const [id, setting] of Object.entries(group as Record<string, PagefindSetting>)) {
      const { fields, select, language } = setting;
      if (!fields?.length || !select?.length || !language)
        throw Error(`indexes.${name}.${id}: pagefind() needs fields, select and language`);
    }
  for (const id of Object.keys(queries))
    throw Error(`queries.${id}: put pagefind() in indexes, under a table`);
}

function declare(label: string, schema: LogicalSchema, setting: PagefindSetting) {
  const columns = table(schema);
  const named = (keys: readonly string[] = []) =>
    keys.map((key) => {
      if (!Object.hasOwn(schema, key))
        throw Error(`${label}: unknown column ${key}. Found: ${Object.keys(schema).join(", ")}`);
      const { kind, nullable } = schema[key];
      if (kind !== "text" || nullable)
        throw Error(`${label}: ${key} must be text without missing values`);
      return columns[key];
    });
  const { fields, select, filterBy, language, ranking } = setting;
  return client.pagefind(columns, {
    fields: named(fields),
    select: named(select),
    filterBy: named(filterBy),
    language,
    ranking,
  });
}

async function compile({ tables, reference, use }: PluginInput): Promise<PluginOutput> {
  const indexes: PluginOutput["indexes"] = Object.create(null);
  const code: Record<string, string> = Object.create(null);
  const searchesOf = use(module, "pagefindSearches");
  const search = use(module, "pagefind");
  for (const [name, { schema, searches }] of Object.entries(tables)) {
    const group = Object.entries(searches as Record<string, PagefindSetting>);
    indexes[name] = client.pagefindSearches(
      Object.fromEntries(
        group.map(([id, setting]) => [id, declare(`indexes.${name}.${id}`, schema, setting)]),
      ),
    );
    const list = (keys: readonly string[]) =>
      "[" + keys.map((key) => reference(name, key)).join(", ") + "]";
    code[name] = [
      searchesOf + "({",
      ...group.flatMap(([id, { fields, select, filterBy, language, ranking }]) => [
        `  ${id}: ${search}(${reference(name)}, {`,
        `    fields: ${list(fields)},`,
        `    select: ${list(select)},`,
        ...(filterBy?.length ? [`    filterBy: ${list(filterBy)},`] : []),
        `    language: ${JSON.stringify(language)},`,
        ...(ranking ? [`    ranking: ${JSON.stringify(ranking)},`] : []),
        "  }),",
      ]),
      "})",
    ].join("\n");
  }
  return { indexes, code: { indexes: code } };
}
