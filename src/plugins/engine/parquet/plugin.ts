import type { Access } from "./access.js";
import { contracts } from "./contracts.js";
import { table, type Column, type LogicalSchema } from "../../../core/logical.js";
import { normalizer, type Normalize } from "../../../core/normalize.js";
import * as client from "./client.js";
import { checkAccess, type TermAccess } from "./inverted.js";
import { termSize, type Tokenize } from "./terms.js";
import { plan, schemas } from "./planner/plan.js";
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
type TermSettings<C = string> = Order & {
  /** Text column whose values can be passed as where when searching. */
  filterBy?: C;
  /** Column that identifies one document when several rows describe the same one. */
  document?: C;
  /** Changes applied before comparing text. Rows keep their original text. Default: none. */
  normalize?: Normalize;
  /** Length of a term: two characters (bigram, the default) or three (trigram). */
  tokenize?: Tokenize;
};
export type ContainsSettings<C = string> = TermSettings<C>;
export type InvertedSettings<C = string> = TermSettings<C> & {
  /** The largest usual search. It sizes the files and never limits a search. */
  access?: TermAccess;
};
type Search =
  | ({ type: "exact"; column: string } & Order)
  | ({ type: "prefix"; column: string } & Order)
  | { type: "covers"; column: string; level?: number }
  | ({ type: "all" } & Order)
  | ({ type: "query" } & Order)
  | ({ type: "contains"; column: string } & ContainsSettings)
  | ({ type: "inverted"; column: string } & InvertedSettings);
type TermSearch = Extract<Search, { type: "contains" | "inverted" }>;
type Setting = Search | { type: "sql" };
export type ParquetSetting<K = any> = Setting & SearchSetting<K>;

const module = "static-db-builder/engine/parquet/client";
/** For tools that work with plugins directly, such as sdb optimize. */
export const enginePlugin: EnginePlugin = { name: "parquet", validate, compile, alternatives };
const code = (name: string, ...args: unknown[]) =>
  callOf("static-db-builder/engine/parquet", name, ...args);

/** Rows whose column equals the value. */
export const exact = <K extends string>(
  column: NoInfer<K>,
  options: Order = {},
): ParquetSetting<K> => ({
  ...options,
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
  options: Order = {},
): ParquetSetting<K> => ({
  ...options,
  plugin: enginePlugin,
  code: code("prefix", column, options),
  type: "prefix",
  column,
});
/** Areas that contain a point. The column holds GeoJSON Polygon or MultiPolygon text. */
export const covers = <K extends string>(
  column: NoInfer<K>,
  options: { level?: number } = {},
): ParquetSetting<K> => ({
  ...options,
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
  ...options,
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
  ...options,
  plugin: enginePlugin,
  code: code("inverted", column, options),
  type: "inverted",
  column,
});
/** Every row, in one file. */
export const all = (options: Order = {}): ParquetSetting => ({
  ...options,
  plugin: enginePlugin,
  code: code("all", options),
  type: "all",
});
/** Rows chosen by conditions passed at call time. The client reads the whole table once. */
export const query = (options: Order = {}): ParquetSetting => ({
  ...options,
  plugin: enginePlugin,
  code: code("query", options),
  type: "query",
});
/** SQL over the tables with query() or all(). Goes in queries. Needs the squirreling package. */
export const sql = (): ParquetSetting => ({
  plugin: enginePlugin,
  code: code("sql"),
  type: "sql",
});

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

const isTermSearch = (setting: Setting): setting is TermSearch =>
  setting.type === "contains" || setting.type === "inverted";

/** Options the reader needs, as columns and plain values. */
function termOptions(setting: TermSearch) {
  const columns = { document: setting.document, filterBy: setting.filterBy };
  const values = {
    ...(setting.normalize?.length ? { normalize: setting.normalize } : {}),
    tokenize: setting.tokenize,
    ...(setting.type === "inverted" ? { access: setting.access } : {}),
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
      return ordered(client.prefix(column(setting.column, ["text"]) as Text), order);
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
      return setting.type === "contains"
        ? ordered(client.contains(text, options), order)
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
function alternatives({ searches, built, overrides }: AlternativesInput): Alternative[] {
  const found: Alternative[] = [];
  // Files are named after the search they belong to, with a suffix when a search has several.
  const paths = Object.entries(searches).flatMap(([table, group]) =>
    Object.keys(group).map((id) => [`${table}_${id}`, `indexes.${table}.${id}`] as const),
  );
  const searchOf = (file: string) =>
    paths
      .filter(([name]) => file === name || file.startsWith(name + "_"))
      .sort((a, b) => b[0].length - a[0].length)[0]?.[1];
  type Built = {
    hashBuckets?: Record<string, number>;
    bucketOverrides?: Record<string, { defaultBuckets: number }>;
  };
  const { hashBuckets = {}, bucketOverrides = {} } = (built ?? {}) as Built;
  for (const [file, buckets] of Object.entries(hashBuckets)) {
    // The rules size a file at a quarter of the bytes one search may read. Half the partitions
    // still leave room for keys that share a file unevenly, and fewer do not.
    const rule = bucketOverrides[file]?.defaultBuckets ?? buckets;
    for (const count of [buckets / 2, buckets * 2]) {
      if (!Number.isSafeInteger(count) || count < rule / 2 || count > rule * 4 || count === rule)
        continue;
      found.push({
        of: searchOf(file),
        name: `${file}-${count}`,
        about:
          count < buckets
            ? `${count} partitions instead of ${buckets}: half the files, larger reads`
            : `${count} partitions instead of ${buckets}: smaller reads, twice the files`,
        tables: { [file]: { layout: { ...overrides?.[file]?.layout, buckets: count } } },
      });
    }
  }
  // The build keeps the list of a prefix search in one file when a prefix search alone is faster
  // that way. Every new client reads that file, also when it runs another search.
  type Cost = { wholeBytes: number; splitBytes: number; candidatePages: number; chosen: { pages: number } };
  const { directoryCosts = {} } = (built ?? {}) as { directoryCosts?: Record<string, Cost> };
  for (const [file, cost] of Object.entries(directoryCosts)) {
    if (cost.candidatePages < 2 || overrides?.[file]?.layout.directory) continue;
    const paged = cost.chosen.pages > 1;
    found.push({
      of: searchOf(file),
      name: paged ? `${file}-whole` : `${file}-paged`,
      about: paged
        ? `the list of files in one file instead of ${cost.chosen.pages} pages: a prefix search takes one round trip less, a new client reads more`
        : `the list of files in ${cost.candidatePages} pages: a new client reads less, a prefix search takes one more round trip`,
      // A round trip that costs nothing always splits the list. One that costs a day never does.
      tables: {
        [file]: {
          layout: { ...overrides?.[file]?.layout, directory: { latencyMs: paged ? 86_400_000 : 0 } },
        },
      },
    });
  }
  // The rows of the terms depend on the dictionary only for which terms to use.
  for (const [table, group] of Object.entries(searches))
    for (const [id, setting] of Object.entries(group as Record<string, ParquetSetting>)) {
      if (setting.plugin !== enginePlugin || setting.type !== "inverted" || setting.access?.readAhead)
        continue;
      const { plugin: _, code: __, returns: ___, type: ____, column, ...options } = setting;
      found.push({
        of: `indexes.${table}.${id}`,
        name: `${table}_${id}-ahead`,
        about:
          "the rows of every term read together with the dictionary: one round trip less, more bytes for a text with many terms",
        searches: {
          [table]: { [id]: inverted(column, { ...options, access: { ...options.access, readAhead: true } }) },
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
        name: `${table}_${id}-parquet`,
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
  const files = new Map<string, string>();
  let whole = false;
  for (const [name, group] of Object.entries(tables))
    for (const [id, setting] of Object.entries(group as Record<string, ParquetSetting>)) {
      const label = `indexes.${name}.${id}`;
      const file = name + "_" + id;
      if (files.has(file))
        throw Error(`${files.get(file)} and ${label} use the same file name. Rename one of them.`);
      files.set(file, label);
      if (setting.type === "sql") throw Error(label + ": put sql() in queries");
      whole ||= setting.type === "query" || setting.type === "all";
      if (!isTermSearch(setting)) continue;
      try {
        normalizer(setting.normalize);
        if (setting.tokenize !== undefined) termSize(setting.tokenize);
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
  overrides,
}: PluginInput): Promise<PluginOutput> {
  const parquet = use(module, "parquet");
  const indexes: Record<string, ReturnType<typeof client.parquet>> = Object.create(null);
  const code: PluginOutput["code"] = { indexes: {}, queries: {} };
  // Tables stored whole, with the file that sql() reads.
  const whole: Record<string, string> = Object.create(null);

  for (const [name, { schema, searches }] of Object.entries(tables)) {
    const group = searches as Record<string, ParquetSetting>;
    const declared: Record<string, ReturnType<typeof declare>> = Object.create(null);
    const lines: string[] = [];
    for (const [id, setting] of Object.entries(group)) {
      const file = name + "_" + id;
      declared[id] = declare(`indexes.${name}.${id}`, schema, setting as Search);
      if (setting.type === "query" || (setting.type === "all" && !whole[name])) whole[name] = file;

      const helper = setting.type === "all" ? "allRows" : setting.type;
      const args = ["column" in setting ? reference(name, setting.column) : reference(name)];
      if (setting.type === "covers" && setting.level !== undefined)
        args.push(`{ level: ${JSON.stringify(setting.level)} }`);
      if (isTermSearch(setting)) {
        const { columns, values } = termOptions(setting);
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
    overrides,
    async prepare({ db, rows }) {
      const relations: Record<string, string> = {};
      // Each table feeds its own searches.
      for (const [name, index] of Object.entries(indexes))
        Object.assign(relations, await index.prepare(name, { db, rows: rows(name) }));
      return relations;
    },
  });
  return { indexes, queries: members, code, builder };
}
