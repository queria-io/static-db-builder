import { checkSettings } from "../../../core/settings.js";
import type { Language } from "./language.js";
import { table, type LogicalSchema } from "../../../core/logical.js";
import type {
  PluginInput,
  PluginOutput,
  PluginSettings,
  EnginePlugin,
  SearchSetting,
} from "../../../core/plugin.js";
import { callOf } from "../../../core/plugin.js";
import * as client from "./client.js";

export type PagefindSettings<C = string> = {
  /** Text columns to search. */
  fields: readonly C[];
  /** Columns returned with each hit. */
  select: readonly C[];
  /** Text columns that can be passed as where when searching. */
  filterBy?: readonly C[];
  /**
   * Language of the text, such as "ja". Decides how Pagefind splits words.
   * japanese() from static-db-builder/engine/pagefind/japanese also finds other spellings.
   */
  language: string | Language;
  /** Weights passed to Pagefind. */
  ranking?: Parameters<typeof client.pagefind>[1]["ranking"];
};
export type PagefindSetting<K = string> = PagefindSettings<K> & SearchSetting<K>;

const partsOf = (language: string | Language) =>
  typeof language === "string" ? { tag: language } : language;

const module = "static-db-builder/engine/pagefind/client";
const plugin: EnginePlugin = { name: "pagefind", validate, compile };

/** Word search in the browser with Pagefind. Needs the pagefind package to build. */
export const pagefind = <K extends string>(
  settings: PagefindSettings<NoInfer<K>>,
): PagefindSetting<K> => {
  checkSettings("pagefind()", settings, ["fields", "select", "filterBy", "language", "ranking"]);
  checkSettings("pagefind() ranking", settings.ranking, [
    "termFrequency",
    "termSimilarity",
    "pageLength",
    "termSaturation",
  ]);
  return {
    ...settings,
    plugin,
    code: callOf("static-db-builder/engine/pagefind", "pagefind", settings),
  };
};

function validate({ tables, queries }: PluginSettings) {
  for (const [name, group] of Object.entries(tables))
    for (const [id, setting] of Object.entries(group as Record<string, PagefindSetting>)) {
      const { fields, select, language } = setting;
      if (!fields?.length || !select?.length || !language)
        throw Error(`indexes.${name}.${id}: pagefind() needs fields, select and language`);
      if (typeof language !== "string" && typeof language.prepare !== "function")
        throw Error(`indexes.${name}.${id}: language must be a tag such as "ja", or japanese()`);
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
  const { tag, normalize, prepare }: Partial<Language> & { tag: string } = partsOf(language);
  return client.pagefind(columns, {
    fields: named(fields),
    select: named(select),
    filterBy: named(filterBy),
    language: tag,
    normalize,
    prepare,
    ranking,
  });
}

/** The app gets only the tag and the names of the normalize steps. */
function languageCode(language: string | Language) {
  const { tag, normalize }: { tag: string; normalize?: readonly string[] } = partsOf(language);
  return [
    `    language: ${JSON.stringify(tag)},`,
    ...(normalize?.length ? [`    normalize: ${JSON.stringify(normalize)},`] : []),
  ];
}

async function compile({ tables, reference, use }: PluginInput): Promise<PluginOutput> {
  const indexes: PluginOutput["indexes"] = Object.create(null);
  const code: Record<string, string> = Object.create(null);
  const rules: Record<string, number> = Object.create(null);
  const searchesOf = use(module, "pagefindSearches");
  const search = use(module, "pagefind");
  for (const [name, { schema, searches }] of Object.entries(tables)) {
    const group = Object.entries(searches as Record<string, PagefindSetting>);
    indexes[name] = client.pagefindSearches(
      Object.fromEntries(
        group.map(([id, setting]) => [id, declare(`indexes.${name}.${id}`, schema, setting)]),
      ),
    );
    for (const [, { language }] of group)
      if (typeof language !== "string") rules[language.rules.name] = language.rules.version;
    const list = (keys: readonly string[]) =>
      "[" + keys.map((key) => reference(name, key)).join(", ") + "]";
    code[name] = [
      searchesOf + "({",
      ...group.flatMap(([id, { fields, select, filterBy, language, ranking }]) => [
        `  ${id}: ${search}(${reference(name)}, {`,
        `    fields: ${list(fields)},`,
        `    select: ${list(select)},`,
        ...(filterBy?.length ? [`    filterBy: ${list(filterBy)},`] : []),
        ...languageCode(language),
        ...(ranking ? [`    ranking: ${JSON.stringify(ranking)},`] : []),
        "  }),",
      ]),
      "})",
    ].join("\n");
  }
  return { indexes, code: { indexes: code }, rules };
}
