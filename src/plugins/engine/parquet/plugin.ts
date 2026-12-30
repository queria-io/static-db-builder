import { checkSettings } from "../../../core/settings.js";
import type { Access } from "./access.js";
import { contracts } from "./contracts.js";
import { table, type Column, type LogicalSchema } from "../../../core/logical.js";
import { ignoreCase, normalizer, type Normalize } from "../../../core/normalize.js";
import * as client from "./client.js";
import { checkAccess, termFiles, type TermAccess } from "./inverted.js";
import { termSize, type Tokenize } from "./terms.js";
import { plan, schemas } from "./planner/plan.js";
import { filteredTable } from "./planner/reader.js";
import {
  checkLayout,
  type FileLayout,
  type KeyLayout,
  type Layouts,
  type PrefixLayout,
  type TermLayout,
} from "./planner/file-layout.js";
import { callOf } from "../../../core/plugin.js";
import type {
  Alternative,
  AlternativesInput,
  PluginInput,
  PluginOutput,
  PluginSettings,
  EnginePlugin,
  SearchSetting,
} from "../../../core/plugin.js";

/** DuckDB sort expressions, such as a column name or "length(title)". */
type Order = { order?: readonly string[] };
/** How the files are written. The build chooses what is left out, and answers stay the same. */
type Written<L> = { layout?: L };
type Spelling = {
  /**
   * Changes applied before comparing text. Rows keep their original text. Default: ["nfkc",
   * "lowercase"], which ignores case and character width. [] compares the text as it is.
   */
  normalize?: Normalize;
};
type TermSettings<C = string> = Order & Spelling & Written<TermLayout> & {
  /** Text column whose values can be passed as where when searching. */
  filterBy?: C;
  /** Column that identifies one document when several rows describe the same one. */
  document?: C;
  /** Length of a term: two characters (bigram, the default) or three (trigram). */
  tokenize?: Tokenize;
};
export type ContainsSettings<C = string> = TermSettings<C> & {
  /** Split the rows for each term into independently addressable chunks. */
  postingRows?: number;
  /**
   * Columns to return, without the searched one. The index then holds no copy of the text, so it
   * is much smaller.
   */
  select?: readonly C[];
  /**
   * With select, the name of a number to add to each result: how many characters come before the
   * first match, after normalize. 0 means that the text starts with the input.
   */
  position?: string;
};
export type InvertedSettings<C = string> = TermSettings<C> & {
  /** The largest usual search. It sizes the files and never limits a search. */
  access?: TermAccess;
};
type Search =
  | ({ type: "exact"; column: string } & Order & Written<KeyLayout>)
  | ({ type: "prefix"; column: string } & Order & Spelling & Written<PrefixLayout>)
  | ({ type: "covers"; column: string; level?: number } & Written<KeyLayout>)
  | ({ type: "all" } & Order & Written<FileLayout>)
  | ({ type: "query" } & Order & Written<FileLayout>)
  | ({ type: "contains"; column: string } & ContainsSettings)
  | ({ type: "inverted"; column: string } & InvertedSettings);
type TermSearch = Extract<Search, { type: "contains" | "inverted" }>;
type Setting = Search | { type: "sql" };
export type ParquetSetting<K = any> = Setting & SearchSetting<K>;

const module = "static-db-builder/engine/parquet/client";
/** For tools that work with plugins directly, such as sdb optimize. */
export const enginePlugin: EnginePlugin = { name: "parquet", validate, compile, alternatives };
const termSettings = ["order", "layout", "filterBy", "document", "normalize", "tokenize"];
const known = {
  exact: ["order", "layout"],
  prefix: ["order", "layout", "normalize"],
  covers: ["level", "layout"],
  contains: [...termSettings, "select", "position", "postingRows"],
  inverted: [...termSettings, "access"],
  all: ["order", "layout"],
  query: ["order", "layout"],
};
/** The settings of a search function, after a check of their names. */
const checked = <O extends object>(name: keyof typeof known, options: O): O => {
  checkSettings(name + "()", options, known[name]);
  return options;
};
const code = (name: string, ...args: unknown[]) =>
  callOf("static-db-builder/engine/parquet", name, ...args);

/** Rows whose column equals the value. */
export const exact = <K extends string>(
  column: NoInfer<K>,
  options: Order & Written<KeyLayout> = {},
): ParquetSetting<K> => ({
  ...checked("exact", options),
  plugin: enginePlugin,
  code: code("exact", column, options),
  // With an order, rows of one key come back in that order, which other engines may not keep.
  returns: options.order?.length ? undefined : "exact:" + column,
  type: "exact",
  column,
});
/** Rows whose column starts with the text. */
export const prefix = <K extends string>(
  column: NoInfer<K>,
  options: Order & Spelling & Written<PrefixLayout> = {},
): ParquetSetting<K> => ({
  ...checked("prefix", options),
  plugin: enginePlugin,
  code: code("prefix", column, options),
  type: "prefix",
  column,
});
/** Areas that contain a point. The column holds GeoJSON Polygon or MultiPolygon text. */
export const covers = <K extends string>(
  column: NoInfer<K>,
  options: { level?: number } & Written<KeyLayout> = {},
): ParquetSetting<K> => ({
  ...checked("covers", options),
  plugin: enginePlugin,
  code: code("covers", column, options),
  type: "covers",
  column,
});
/** Rows whose column contains the text. */
export const contains = <K extends string>(
  column: NoInfer<K>,
  options: ContainsSettings<NoInfer<K>> = {},
): ParquetSetting<K> => ({
  ...checked("contains", options),
  plugin: enginePlugin,
  code: code("contains", column, options),
  type: "contains",
  column,
});
/** Terms of a column and the rows with them. The app picks the terms and ranks the rows. */
export const inverted = <K extends string>(
  column: NoInfer<K>,
  options: InvertedSettings<NoInfer<K>> = {},
): ParquetSetting<K> => ({
  ...checked("inverted", options),
  plugin: enginePlugin,
  code: code("inverted", column, options),
  type: "inverted",
  column,
});
/** Every row, in one file. */
export const all = (options: Order & Written<FileLayout> = {}): ParquetSetting => ({
  ...checked("all", options),
  plugin: enginePlugin,
  code: code("all", options),
  type: "all",
});
/** Rows chosen by conditions passed at call time. The client reads the whole table once. */
export const query = (options: Order & Written<FileLayout> = {}): ParquetSetting => ({
  ...checked("query", options),
  plugin: enginePlugin,
  code: code("query", options),
  type: "query",
});
/** SQL over the tables with query() or all(). Goes in queries. Needs the squirreling package. */
export const sql = (...none: never[]): ParquetSetting => {
  checkSettings("sql()", none[0], []);
  return { plugin: enginePlugin, code: code("sql"), type: "sql" };
};

const searchFunctions = { exact, prefix, covers, contains, inverted, all, query };
/** The same search with some options replaced, and its code. */
function withOptions(setting: ParquetSetting & Search, change: object): ParquetSetting {
  const { plugin: _, code: __, returns: ___, type, ...rest } = setting;
  const { column, ...options } = { column: undefined, ...rest };
  const make = searchFunctions[type] as (...args: unknown[]) => ParquetSetting;
  return make(...(column === undefined ? [] : [column]), { ...options, ...change });
}

/** Row order within a file. Only the build uses it, so the generated code omits it. */
function ordered<I extends { tables(name: string): Record<string, Access> }>(
  index: I,
  order: readonly string[] | undefined,
): I {
  if (!order) return index;
  const tables = (name: string) =>
    Object.fromEntries(
      Object.entries(index.tables(name)).map(([key, access]) => [
        key,
        access.by === "key" && access.distinct ? access : { ...access, order },
      ]),
    );
  return { ...index, tables };
}

function batchSize(setting: TermSearch) {
  if (setting.type !== "contains" || setting.select || setting.document) return undefined;
  // With no global order, keep frequent terms partitioned by filter value.
  // Otherwise interleaved values can force a filtered query to read every batch.
  if (setting.filterBy && !setting.order?.length) return setting.postingRows;
  return setting.postingRows ?? ("auto" as const);
}

/** Layouts of one search, by the name of its files. */
function layoutsOf(file: string, setting: Search): Layouts {
  const { layout } = setting;
  if (!layout) return {};
  if (!isTermSearch(setting)) return { [file]: { layout: layout as PrefixLayout } };
  const { dictionary, postings } = layout as TermLayout;
  const files = filesOf(file, setting);
  // Rows split by filterBy are written to files of their own, whose number follows the values.
  const { buckets: _, ...split } = postings ?? {};
  return {
    ...(dictionary && { [files.dictionary]: { layout: dictionary } }),
    ...(postings && { [files.postings]: { layout: postings } }),
    ...(setting.filterBy &&
      !batchSize(setting) &&
      postings && { [filteredTable(files.postings)]: { layout: split } }),
  };
}
const layoutFields = {
  exact: ["buckets", "zstdLevel"],
  prefix: ["buckets", "fileList", "zstdLevel"],
  covers: ["buckets", "zstdLevel"],
  all: ["zstdLevel"],
  query: ["zstdLevel"],
};
function validateLayout(label: string, setting: Search) {
  const { layout } = setting;
  if (layout === undefined) return;
  if (!isTermSearch(setting)) 
    return checkLayout(label, layout as PrefixLayout, layoutFields[setting.type]);
  const parts = layout as Record<string, KeyLayout>;
  for (const [part, value] of Object.entries(parts)) {
    if (part !== "dictionary" && part !== "postings")
      throw Error(`${label}: unknown setting ${part}. Use one of: dictionary, postings`);
    checkLayout(`${label}.${part}`, value, ["buckets", "zstdLevel"]);
  }
}

/** The names of the files, which also say how the text is compared. */
const filesOf = (file: string, setting: TermSearch) =>
  termFiles(file, {
    ...setting,
    postingRows: batchSize(setting),
    normalize: setting.normalize ?? ignoreCase,
    places: !!selected(setting),
  });
/** The columns that contains() returns, if the config chooses them. */
const selected = (setting: Setting) => (setting.type === "contains" ? setting.select : undefined);

const isTermSearch = (setting: Setting): setting is TermSearch =>
  setting.type === "contains" || setting.type === "inverted";

/** The app gets the steps in the generated file, so a later default does not change them. */
const spelling = ({ normalize = ignoreCase }: Spelling) => (normalize.length ? { normalize } : {});
/** Options the reader needs, as columns and plain values. */
function termOptions(setting: TermSearch) {
  const columns = { document: setting.document, filterBy: setting.filterBy };
  const values = {
    ...spelling(setting),
    tokenize: setting.tokenize,
    ...(setting.type === "inverted"
      ? { access: setting.access }
      : { position: setting.position, postingRows: batchSize(setting) }),
  };
  return { columns, values };
}

function declare(label: string, schema: LogicalSchema, setting: Search) {
  const columns = table(schema);
  const column = (key: string, kinds: readonly string[]) => {
    if (!Object.hasOwn(schema, key))
      throw Error(`${label}: unknown column ${key}. Found: ${Object.keys(schema).join(", ")}`);
    if (!kinds.includes(schema[key].kind))
      throw Error(
        `${label}: ${key} is ${schema[key].kind}, expected ${kinds.join(" or ")}. Use another column or search, or change the type in the source`,
      );
    return columns[key];
  };
  type Text = Column<LogicalSchema> & { kind: "text" };
  type Key = Column<LogicalSchema> & { kind: "text" | "integer" | "bigint" };
  const keys = ["text", "integer", "bigint"];
  const order = "order" in setting ? setting.order : undefined;
  switch (setting.type) {
    case "covers":
      return client.covers(column(setting.column, ["text"]) as Text, {
        level: setting.level,
      });
    case "exact":
      return client.exact(column(setting.column, keys) as Key, { order });
    case "prefix":
      return ordered(client.prefix(column(setting.column, ["text"]) as Text, spelling(setting)), order);
    case "all":
      return client.allRows(columns, { order });
    case "query":
      return client.query(columns, { order });
    case "contains":
    case "inverted": {
      const { document, filterBy } = setting;
      const options = {
        ...(document ? { document: column(document, keys) as Key } : {}),
        ...(filterBy ? { filterBy: column(filterBy, ["text"]) as Text } : {}),
        ...termOptions(setting).values,
      };
      const text = column(setting.column, ["text"]) as Text;
      const select = selected(setting);
      if (select) {
        const chosen = select.map((name) => column(name, [schema[name]?.kind]));
        try {
          return client.containsSelect(text, chosen, { ...termOptions(setting).values, order });
        } catch (error) {
          throw Error(`${label}: ${(error as Error).message}`);
        }
      }
      return setting.type === "contains"
        ? ordered(client.contains(text, { ...options, order }), order)
        : ordered(client.inverted(text, options), order);
    }
    default:
      throw Error(label + ": unknown search " + JSON.stringify(setting));
  }
}

/**
 * Halves and doubles the partitions of files split by key hash, pages the file list of a prefix
 * search, and offers exact() in place of the same search of another engine.
 */
function alternatives({ searches, built }: AlternativesInput): Alternative[] {
  const found: Alternative[] = [];
  type Owner = { table: string; id: string; setting: ParquetSetting & Search; part?: keyof TermLayout };
  const owners = new Map<string, Owner>();
  for (const [table, group] of Object.entries(searches))
    for (const [id, found] of Object.entries(group)) {
      if (found.plugin !== enginePlugin) continue;
      const setting = found as ParquetSetting & Search;
      const file = table + "." + id;
      if (!isTermSearch(setting)) owners.set(file, { table, id, setting });
      else
        for (const [part, name] of Object.entries(filesOf(file, setting)))
          owners.set(name, { table, id, setting, part: part as keyof TermLayout });
    }
  /** The search with a change to the layout of one of its files. */
  const relaid = ({ table, id, setting, part }: Owner, change: PrefixLayout) => {
    const now = setting.layout as Record<string, object> | undefined;
    const layout = part ? { ...now, [part]: { ...now?.[part], ...change } } : { ...now, ...change };
    return {
      of: `indexes.${table}.${id}`,
      searches: { [table]: { [id]: withOptions(setting, { layout }) } },
    };
  };
  type Built = {
    postingRows?: Record<string, number>;
    hashBuckets?: Record<string, number>;
    bucketOverrides?: Record<string, { defaultBuckets: number }>;
  };
  const { hashBuckets = {}, bucketOverrides = {}, postingRows: automatic = {} } = (built ?? {}) as Built;
  for (const [file, buckets] of Object.entries(hashBuckets)) {
    const owner = owners.get(file);
    if (!owner) continue;
    // The rules size a file at a quarter of the bytes one search may read. Half the partitions
    // still leave room for keys that share a file unevenly, and fewer do not.
    const rule = bucketOverrides[file]?.defaultBuckets ?? buckets;
    for (const count of [buckets / 2, buckets * 2]) {
      if (!Number.isSafeInteger(count) || count < rule / 2 || count > rule * 4 || count === rule)
        continue;
      found.push({
        ...relaid(owner, { buckets: count }),
        name: `${file}-${count}`,
        about:
          count < buckets
            ? `${count} partitions instead of ${buckets}: half the files, larger reads`
            : `${count} partitions instead of ${buckets}: smaller reads, twice the files`,
      });
    }
  }
  // The build keeps the list of a prefix search in one file when a prefix search alone is faster
  // that way. Every new client reads that file, also when it runs another search.
  type Cost = { wholeBytes: number; splitBytes: number; candidatePages: number; chosen: { pages: number } };
  const { directoryCosts = {} } = (built ?? {}) as { directoryCosts?: Record<string, Cost> };
  for (const [file, cost] of Object.entries(directoryCosts)) {
    const owner = owners.get(file);
    if (!owner || cost.candidatePages < 2) continue;
    if ((owner.setting.layout as PrefixLayout | undefined)?.fileList) continue;
    const paged = cost.chosen.pages > 1;
    found.push({
      ...relaid(owner, { fileList: paged ? "whole" : "paged" }),
      name: paged ? `${file}-whole` : `${file}-paged`,
      about: paged
        ? `the list of files in one file instead of ${cost.chosen.pages} pages: a prefix search takes one round trip less, a new client reads more`
        : `the list of files in ${cost.candidatePages} pages: a new client reads less, a prefix search takes one more round trip`,
    });
  }
  // Try different batch sizes for substring searches and read-ahead for inverted indexes.
  for (const [table, group] of Object.entries(searches))
    for (const [id, setting] of Object.entries(group as Record<string, ParquetSetting>)) {
      if (setting.plugin !== enginePlugin) continue;
      if (setting.type === "contains" && !setting.document && !setting.select) {
        // Compare the sizes on either side of the actual build.
        const n = setting.postingRows ?? automatic[filesOf(table + "." + id, setting).postings];
        const sizes = n === undefined ? [128, 512] : [Math.floor(n / 2), n * 2];
        for (const postingRows of sizes) {
          if (!Number.isSafeInteger(postingRows) || postingRows < 1) continue;
          found.push({
            of: `indexes.${table}.${id}`,
            name: `${table}.${id}-postingRows-${postingRows}`,
            about: `up to ${postingRows} candidates per batch for each term`,
            searches: { [table]: { [id]: withOptions(setting, { postingRows }) } },
          });
        }
      }
      if (setting.type !== "inverted" || setting.access?.readAhead) continue;
      found.push({
        of: `indexes.${table}.${id}`,
        name: `${table}.${id}-ahead`,
        about:
          "the rows of every term read together with the dictionary: one round trip less, more bytes for a text with many terms",
        searches: {
          [table]: { [id]: withOptions(setting, { access: { ...setting.access, readAhead: true } }) },
        },
        sameFiles: true,
      });
    }
  for (const [table, group] of Object.entries(searches))
    for (const [id, setting] of Object.entries(group)) {
      const column = /^exact:(.+)$/.exec(setting.returns ?? "")?.[1];
      if (column === undefined || setting.plugin === enginePlugin) continue;
      found.push({
        of: `indexes.${table}.${id}`,
        name: `${table}.${id}-parquet`,
        about: "one file per partition of keys: more files, no byte ranges needed",
        searches: { [table]: { [id]: exact(column) } },
      });
    }
  return found;
}

async function loadSql() {
  try {
    return (await import("./sql.js")).sql;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
    throw Error("sql() needs a package. Run: npm install --save-exact squirreling@0.17.17");
  }
}

async function validate({ tables, queries }: PluginSettings) {
  let whole = false;
  for (const [name, group] of Object.entries(tables))
    for (const [id, setting] of Object.entries(group as Record<string, ParquetSetting>)) {
      const label = `indexes.${name}.${id}`;
      if (setting.type === "sql") throw Error(label + ": put sql() in queries");
      validateLayout(label + ".layout", setting);
      whole ||= setting.type === "query" || setting.type === "all";
      if (!isTermSearch(setting) && setting.type !== "prefix") continue;
      try {
        normalizer(setting.normalize);
        if (setting.type === "prefix") continue;
        if (setting.tokenize !== undefined) termSize(setting.tokenize);
        if (setting.type === "contains" && setting.postingRows !== undefined) {
          if (!Number.isSafeInteger(setting.postingRows) || setting.postingRows < 1)
            throw Error("postingRows must be a positive integer");
          if (setting.document || setting.select)
            throw Error("postingRows cannot be used with document or select");
        }
        if (selected(setting))
          for (const [name, value] of Object.entries({
            filterBy: setting.filterBy,
            document: setting.document,
            "layout.dictionary": setting.layout?.dictionary,
          }))
            if (value !== undefined) throw Error(`${name} cannot be used with select`);
        if (setting.type === "contains" && setting.position !== undefined && !setting.select)
          throw Error("position requires select");
        if (setting.type === "inverted") checkAccess(setting.access, setting.filterBy);
      } catch (error) {
        throw Error(`${label}: ${(error as Error).message}`);
      }
    }
  for (const [id, setting] of Object.entries(queries as Record<string, ParquetSetting>)) {
    if (setting.type !== "sql") throw Error(`queries.${id}: only sql() can be used here`);
    if (!whole) throw Error(`queries.${id}: sql() needs a table with query() or all()`);
    await loadSql();
  }
}

async function compile({
  tables,
  queries,
  reference,
  use,
}: PluginInput): Promise<PluginOutput> {
  const parquet = use(module, "parquet");
  const indexes: Record<string, ReturnType<typeof client.parquet>> = Object.create(null);
  const code: PluginOutput["code"] = { indexes: {}, queries: {} };
  // Tables stored whole, with the file that sql() reads.
  const whole: Record<string, string> = Object.create(null);
  const layouts: Layouts = {};

  for (const [name, { schema, searches }] of Object.entries(tables)) {
    const group = searches as Record<string, ParquetSetting>;
    const declared: Record<string, ReturnType<typeof declare>> = Object.create(null);
    const lines: string[] = [];
    for (const [id, setting] of Object.entries(group)) {
      const file = name + "." + id;
      declared[id] = declare(`indexes.${name}.${id}`, schema, setting as Search);
      Object.assign(layouts, layoutsOf(file, setting as Search));
      if (setting.type === "query" || (setting.type === "all" && !whole[name])) whole[name] = file;

      const select = selected(setting);
      const helper =
        setting.type === "all" ? "allRows" : select ? "containsSelect" : setting.type;
      const args = ["column" in setting ? reference(name, setting.column) : reference(name)];
      if (setting.type === "covers" && setting.level !== undefined)
        args.push(`{ level: ${JSON.stringify(setting.level)} }`);
      if (setting.type === "prefix" && spelling(setting).normalize)
        args.push(`{ normalize: ${JSON.stringify(spelling(setting).normalize)} }`);
      if (isTermSearch(setting)) {
        const { columns, values } = termOptions(setting);
        if (select) args.push(`[${select.map((column) => reference(name, column)).join(", ")}]`);
        const options = [
          ...Object.entries(columns).flatMap(([k, v]) =>
            v ? [`${k}: ${reference(name, v)}`] : [],
          ),
          ...Object.entries(values).flatMap(([k, v]) =>
            v === undefined ? [] : [`${k}: ${JSON.stringify(v)}`],
          ),
        ];
        if (options.length) args.push("{ " + options.join(", ") + " }");
      }
      lines.push(`  ${id}: ${use(module, helper)}(${args.join(", ")}),`);
    }
    indexes[name] = client.parquet(table(schema), declared, {
      namespace: name,
    });
    code.indexes[name] = [
      parquet + "(",
      `  ${reference(name)},`,
      "  {",
      ...lines.map((line) => "  " + line),
      "  },",
      `  { namespace: ${JSON.stringify(name)} },`,
      ")",
    ].join("\n");
  }

  const members: NonNullable<PluginOutput["queries"]> = Object.create(null);
  for (const id of Object.keys(queries)) {
    const run = await loadSql();
    members[id] = run(
      Object.fromEntries(
        Object.entries(whole).map(([name, file]) => [name, [file, table(tables[name].schema)]]),
      ),
    );
    code.queries![id] = [
      use("static-db-builder/engine/parquet/sql", "sql") + "({",
      ...Object.entries(whole).map(
        ([name, file]) => `  ${name}: [${JSON.stringify(file)}, ${reference(name)}],`,
      ),
      "})",
    ].join("\n");
  }
  // Only a build needs the writer.
  const { parquetBuilder } = await import("./builder.js");
  const planned = plan(indexes);
  const builder = parquetBuilder({
    tables: planned,
    logical: schemas(planned, contracts(indexes)),
    overrides: layouts,
    async prepare({ db, rows, sizing }) {
      const relations: Record<string, string> = {};
      // Each table feeds its own searches.
      for (const [name, index] of Object.entries(indexes))
        Object.assign(relations, await index.prepare(name, { db, rows: rows(name), sizing }));
      return relations;
    },
  });
  return { indexes, queries: members, code, builder };
}
