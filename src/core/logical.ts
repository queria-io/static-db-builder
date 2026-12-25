import { identifier } from "./names.js";

export type LogicalColumn = (
  | { kind: "integer" | "text" | "bigint" | "date" | "boolean" | "real" | "timestamp" | "bytes" }
  | { kind: "list"; element: LogicalColumn }
  | { kind: "struct"; fields: Readonly<Record<string, LogicalColumn>> }
) & { nullable: boolean };
export type LogicalSchema = Record<string, LogicalColumn>;

export const integer = () => ({ kind: "integer", nullable: false }) as const;
export const text = () => ({ kind: "text", nullable: false }) as const;
export const bigint = () => ({ kind: "bigint", nullable: false }) as const;
export const boolean = () => ({ kind: "boolean", nullable: false }) as const;
export const real = () => ({ kind: "real", nullable: false }) as const;
export const date = () => ({ kind: "date", nullable: false }) as const;
export const timestamp = () => ({ kind: "timestamp", nullable: false }) as const;
/** Binary data. Rows hold a Uint8Array. A bytes column cannot be a key or a filter. */
export const bytes = () => ({ kind: "bytes", nullable: false }) as const;
export const list = <C extends LogicalColumn>(element: C) =>
  ({ kind: "list", element, nullable: false }) as const;
/** Named values, from a STRUCT column. Rows hold an object. A struct cannot be a key, a filter or a sort key. */
export const struct = <const F extends Record<string, LogicalColumn>>(fields: F) =>
  ({ kind: "struct", fields, nullable: false }) as const;
export const nullable = <C extends LogicalColumn>(column: C) =>
  ({ ...column, nullable: true }) as Omit<C, "nullable"> & { nullable: true };

type Values = {
  integer: number;
  text: string;
  bigint: bigint;
  boolean: boolean;
  real: number;
  date: Date;
  timestamp: Date;
  bytes: Uint8Array;
};
export type Value<C extends LogicalColumn> =
  | (C extends { kind: "list"; element: infer E extends LogicalColumn }
      ? Value<E>[]
      : C extends { kind: "struct"; fields: infer F extends Record<string, LogicalColumn> }
        ? { -readonly [K in keyof F]: Value<F[K]> }
        : C extends { kind: keyof Values }
        ? Values[C["kind"]]
        : never)
  | (C["nullable"] extends true ? null : never);

export type Row<S extends LogicalSchema> = { -readonly [K in keyof S]: Value<S[K]> };
export type Column<S extends LogicalSchema, K extends keyof S & string = keyof S & string> = {
  readonly logical: S;
  readonly name: K;
  readonly kind: S[K]["kind"];
};

export const schemaKey = Symbol("SDB schema");
export type Table<S extends LogicalSchema> = {
  readonly [schemaKey]: S;
} & { readonly [K in keyof S & string]: Column<S, K> };

export type InferRow<T extends { [schemaKey]: LogicalSchema }> = Row<T[typeof schemaKey]>;

export function table<const S extends LogicalSchema>(logical: S): Table<S> {
  if (!Object.keys(logical).length) throw Error("Declare at least one table column");
  const refs = Object.entries(logical).map(([name, column]) => [
    identifier(name),
    { name, logical, kind: column.kind },
  ]);
  return Object.assign(Object.fromEntries(refs), { [schemaKey]: logical }) as Table<S>;
}

export function columnName(schema: LogicalSchema, column: Column<LogicalSchema>) {
  if (column.logical !== schema)
    throw Error("Column " + column.name + " belongs to a different table");
  return identifier(column.name);
}
