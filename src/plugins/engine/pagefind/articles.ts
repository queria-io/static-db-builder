import { checkObject, checkOptions, invalid } from "../../../core/errors.js";
import {
  columnName,
  schemaKey,
  type Column,
  type LogicalSchema,
  type Table,
} from "../../../core/logical.js";
import type { SeparateFiles, SeparateOutput } from "../../../core/engine.js";
import { normalizer, type Normalize } from "../../../core/normalize.js";

export type Document = Record<string, string>;
export type ArticleOptions<S extends LogicalSchema, F extends string, K extends string> = {
  fields: readonly Column<S>[];
  filterBy?: readonly Column<S, F & keyof S>[];
  select: readonly Column<S, K & keyof S>[];
  language: string;
  /** Changes applied to both the stored text and the search text. */
  normalize?: Normalize;
};
export type Request<F extends string> = {
  limit?: number;
  where?: [F] extends [never] ? never : Partial<Record<F, string>>;
};
export type Assets = SeparateFiles;
export type Output = SeparateOutput;

export function description<S extends LogicalSchema, F extends string, K extends string>(
  table: Table<S>,
  options: ArticleOptions<S, F, K>,
) {
  const schema = table[schemaKey];
  const name = (column: Column<S>) => {
    const key = columnName(schema, column);
    if (schema[key].kind !== "text" || schema[key].nullable)
      throw Error("Article columns require non-null text: " + key);
    return key;
  };
  const fields = options.fields.map(name);
  const filterBy = (options.filterBy ?? []).map(name);
  const select = options.select.map(name);
  if (!fields.length || !select.length || !options.language)
    throw Error("Missing article fields, select or language");
  const { language, normalize } = options;
  normalizer(normalize);
  // Left out when unused, so that indexes built without it still match the declaration.
  return { fields, filterBy, select, language, ...(normalize?.length ? { normalize } : {}) };
}
export type Description = ReturnType<typeof description>;

export function request<F extends string>(
  names: string[],
  options: Request<F> = {},
) {
  checkOptions(options, ["limit", "where"]);
  const { limit = Number.MAX_SAFE_INTEGER, where } = options;
  if (where !== undefined) checkObject("where", where);
  if (!Number.isSafeInteger(limit) || limit < 0) throw invalid("Invalid limit");
  const filters = Object.entries(where ?? {}) as [string, string][];
  for (const [name, value] of filters) {
    if (!names.includes(name) || typeof value !== "string" || !value.trim())
      throw invalid("Invalid filter " + name);
  }
  return { limit, filters };
}

export function project(row: Document, columns: string[]): Document {
  return Object.fromEntries(columns.map((key) => [key, row[key]]));
}

// A structural type keeps DOM libraries optional for Worker and Node consumers.
export type SearchInput = {
  addEventListener(type: "focus", listener: () => void): void;
  removeEventListener(type: "focus", listener: () => void): void;
  matches?(selector: string): boolean;
};
