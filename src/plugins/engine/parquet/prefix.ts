import { checkKey, checkOptions, countRows, type Limit } from "../../../core/errors.js";
import { copyRow } from "../../../core/copy.js";
import { normalizer, type Normalize } from "../../../core/normalize.js";
import { preloadDirectory } from "./planner/table-transport.js";
import { sortedReader } from "./planner/reader.js";
import type { PrepareContext } from "./prepare.js";
import type { Access } from "./access.js";
import type { Read, open } from "./planner/reader.js";

import {
  columnName,
  schemaKey,
  text,
  type Table,
  type Column,
  type LogicalSchema,
  type Row,
} from "../../../core/logical.js";

export function all<S extends LogicalSchema>(
  table: Table<S>,
  options?: { optional?: boolean; order?: readonly Column<NoInfer<S>>[] },
): { kind: "plain"; order: string[]; logical: S; optional?: boolean };
export function all(
  column: string,
  options?: { optional?: boolean },
): { kind: "plain"; order: string[]; optional?: boolean };
export function all(
  column: string | Table<LogicalSchema>,
  options: { optional?: boolean; order?: readonly Column<LogicalSchema>[] } = {},
) {
  if (typeof column !== "string")
    return {
      kind: "plain" as const,
      logical: column[schemaKey],
      ...options,
      order: options.order?.map((c) => '"' + columnName(column[schemaKey], c) + '"') ?? [],
    };
  return { kind: "plain" as const, ...options, order: [column] };
}

/** Point reads from an already materialized catalog relation. */
export function lookup(key: string, options: { order: readonly string[] }) {
  return {
    kind: "hash" as const,
    key,
    buckets: "auto" as const,
    secondary: true,
    order: options.order,
  };
}

/** Holds the normalized text by which the rows are sorted. Searches leave it out of the rows. */
const spelledKey = "sdb_key";

/**
 * Sorted by the prefix column, then by the requested tie breakers. With normalize, sorted and
 * found by the normalized text of the column.
 */
export function prefix<S extends LogicalSchema>(
  column: Column<S> & { kind: "text" },
  options?: { order?: readonly Column<NoInfer<S>>[]; normalize?: Normalize },
): ReturnType<typeof sorted<Row<S>>> & { logical: S };
export function prefix<R extends object = Record<string, unknown>>(
  table: string,
  column: keyof R & string,
  options: { order: readonly string[] },
): ReturnType<typeof sorted<R>>;
export function prefix(
  input: string | Column<LogicalSchema>,
  arg?: string | { order?: readonly Column<LogicalSchema>[]; normalize?: Normalize },
  options?: { order: readonly string[] },
) {
  if (typeof input === "string") return sorted(input, arg as string, options!);
  const { order = [], normalize = [] } = typeof arg === "object" ? arg : {};
  const { logical, name: column } = input;
  const names = order.map((c) => '"' + columnName(logical, c) + '"');
  if (!normalize.length) return { ...sorted(undefined, column, { order: names }), logical };
  return { ...spelled(column, logical, names, normalize), logical };
}

function spelled(column: string, logical: LogicalSchema, order: string[], normalize: Normalize) {
  if (Object.keys(logical).some((name) => name.toLowerCase() === spelledKey))
    throw Error(`Column "${spelledKey}" is reserved by prefix()`);
  const spell = normalizer(normalize);
  const index = sorted<Record<string, unknown>>(undefined, spelledKey, { order });
  return {
    ...index,
    async prepare(name: string, { db, rows }: PrepareContext) {
      const { prepareKey } = await import("#sdb-inverted-build");
      const projection = Object.keys(logical);
      return prepareKey(db, rows, { column, key: spelledKey, projection, normalize }, name);
    },
    tables(name: string): Record<string, Access> {
      return {
        [name]: {
          by: "prefix",
          key: spelledKey,
          order,
          logical: { [spelledKey]: text(), ...logical },
        },
      };
    },
    bind(db: ReturnType<typeof open>, name: string, read: Read) {
      const find = index.bind(db, name, read);
      return async (query: string, options?: Limit) => {
        checkKey(column, "text", query);
        const rows = await find(spell(query), options);
        return rows.map(({ [spelledKey]: _, ...row }) => row);
      };
    },
  };
}

function sorted<R extends object = Record<string, unknown>>(
  table: string | undefined,
  column: keyof R & string,
  options: { order: readonly string[] },
) {
  return {
    features: { sorted: sortedReader, preloadDirectory },
    // A file input or the primary catalog table is already materialized.
    prepare: (name: string, { rows, primaryTable }: PrepareContext): Record<string, string> =>
      table && primaryTable && table !== primaryTable ? {} : { [table ?? name]: rows },
    tables(name: string): Record<string, Access> {
      return { [table ?? name]: { by: "prefix", key: column, order: options.order } };
    },
    bind(db: ReturnType<typeof open>, name: string, read: Read) {
      return async (query: string, options?: Limit): Promise<R[]> => {
        checkKey(column, "text", query);
        // Anything but an object is ignored, because values.map(search) passes an index.
        if (typeof options === "object") checkOptions(options, ["limit"]);
        const most = countRows(options?.limit);
        return (await db.startsWith<R>(read, table ?? name, query)).slice(0, most).map(copyRow);
      };
    },
  };
}
