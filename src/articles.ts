import { columnName, schemaKey, type Column, type LogicalSchema, type Table } from "./logical.js";
import type { AssetEngine } from "./engine.js";

export type Document = Record<string, string>;
export type ArticleOptions<S extends LogicalSchema, F extends string, K extends string> = {
  fields: readonly Column<S>[];
  filterBy?: readonly Column<S, F & keyof S>[];
  select: readonly Column<S, K & keyof S>[];
  language: string;
};
export type Request<F extends string> = {
  limit?: number;
  where?: [F] extends [never] ? never : Partial<Record<F, string>>;
};
export type Assets = Parameters<AssetEngine<unknown>["bindAssets"]>[0];
export type Output = Parameters<AssetEngine<unknown>["write"]>[0];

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
  return { fields, filterBy, select, language: options.language };
}
export type Description = ReturnType<typeof description>;

export function request<F extends string>(
  names: string[],
  { limit = Number.MAX_SAFE_INTEGER, where }: Request<F> = {},
) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw Error("Invalid limit");
  const filters = Object.entries(where ?? {}) as [string, string][];
  for (const [name, value] of filters) {
    if (!names.includes(name) || typeof value !== "string" || !value.trim())
      throw Error("Invalid filter " + name);
  }
  return { limit, filters };
}

export function project(row: Document, columns: string[]): Document {
  return Object.fromEntries(columns.map((key) => [key, row[key]]));
}

export function loadRows({ files }: Assets) {
  let pending: Promise<Document[]> | undefined;
  return () =>
    (pending ??= files("rows.json")
      .then((bytes) => {
        if (!bytes) throw Error("Missing rows.json");
        return JSON.parse(new TextDecoder().decode(bytes)) as Document[];
      })
      .catch((error) => {
        pending = undefined;
        throw error;
      }));
}

// A structural type keeps DOM libraries optional for Worker and Node consumers.
export type SearchInput = {
  addEventListener(type: "focus", listener: () => void): void;
  removeEventListener(type: "focus", listener: () => void): void;
  matches?(selector: string): boolean;
};
