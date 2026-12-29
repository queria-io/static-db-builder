import { withoutOptions } from "../../../core/errors.js";
import { copyRow } from "../../../core/copy.js";
import type { BuildIndex, PrepareContext } from "./prepare.js";
import { schemaKey, type LogicalSchema, type Table, type Row } from "../../../core/logical.js";
import { fileName } from "../../../core/names.js";
import type { Access } from "./access.js";
import { engine, type Binding } from "./engine.js";
import type { Read, open } from "./planner/reader.js";
export { covers, type Point } from "./covers.js";
export { exact } from "./exact.js";
export { contains, combineContains } from "./contains.js";
export { containsSelect } from "./contains-select.js";
export { inverted, type Term, type TermAccess, type TermMatch } from "./inverted.js";
export { prefix } from "./prefix.js";
export { query, type Query, type Where, type OrderBy } from "./query.js";

/** Every row of the table, as a search inside parquet(). */
export function allRows<S extends LogicalSchema>(
  table: Table<S>,
  options: { order?: readonly string[] } = {},
) {
  return {
    logical: table[schemaKey],
    prepare: (name: string, { rows }: PrepareContext) => ({ [name]: rows }),
    tables: (name: string): Record<string, Access> => ({
      [name]: { by: "all", order: options.order ?? [] },
    }),
    bind: (db: ReturnType<typeof open>, name: string, read: Read) =>
      withoutOptions(async () => (await db.all<Row<S>>(read, name)).map(copyRow), 0),
  };
}

type Declaration = Binding & BuildIndex & { logical?: LogicalSchema };
type Bound<I extends Record<string, Declaration>, S extends LogicalSchema> = keyof I extends never
  ? { all(): Promise<Row<S>[]> }
  : { [K in keyof I]: ReturnType<I[K]["bind"]> };

export function parquet<S extends LogicalSchema, I extends Record<string, Declaration> = {}>(
  table: Table<S>,
  indexes: I = {} as I,
  /** Prefix for file names, so that two tables can use the same search name. */
  { namespace }: { namespace?: string } = {},
) {
  const physical = (key: string) => (namespace ? fileName(namespace) + "." + key : key);
  const logical = table[schemaKey];
  const entries = Object.entries(indexes);
  for (const [key, index] of entries) {
    fileName(key);
    if (index.logical && index.logical !== logical)
      throw Error("Index belongs to a different table: " + key);
  }
  return {
    logical,
    indexes,
    engine,
    features: Object.assign(
      {},
      ...entries.map(([, index]) => index.features),
    ) as Binding["features"],
    tables(name: string) {
      const tables: Record<string, Access> = Object.create(null);
      if (!entries.length) tables[name] = { by: "all", order: [] };
      for (const [key, index] of entries) {
        for (const [id, access] of Object.entries(index.tables(physical(key)))) {
          if (Object.hasOwn(tables, id)) throw Error("duplicate table " + id);
          tables[id] = access;
        }
      }
      return tables;
    },
    async prepare(name: string, ctx: PrepareContext) {
      if (!entries.length) return { [name]: ctx.rows };
      const result: Record<string, string> = Object.create(null);
      for (const [key, index] of entries)
        Object.assign(result, await index.prepare(physical(key), ctx));
      return result;
    },
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream: Read): Bound<I, S> {
      return (
        entries.length
          ? Object.fromEntries(
              entries.map(([key, index]) => [key, index.bind(db, physical(key), read, stream)]),
            )
          : { all: withoutOptions(async () => (await db.all<Row<S>>(read, name)).map(copyRow), 0) }
      ) as Bound<I, S>;
    },
  };
}
