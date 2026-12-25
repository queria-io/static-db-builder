import { copyRow } from "../../../core/copy.js";
import type { Access } from "./access.js";
import type { open, Read } from "./planner/reader.js";
import { normalizer, type Normalize } from "../../../core/normalize.js";
import type { PrepareContext } from "./prepare.js";
import {
  schemaKey,
  type LogicalColumn,
  type LogicalSchema,
  type Row,
  type Table,
  type Value,
} from "../../../core/logical.js";

type Scalar<C extends LogicalColumn> = NonNullable<Value<C>>;
type OrNull = {
  /** Also match rows where this column is empty. Goes with another condition. */
  orNull?: true;
};
type Element<C extends LogicalColumn> = C extends { kind: "list"; element: infer E }
  ? E extends LogicalColumn
    ? Scalar<E>
    : never
  : never;
type ListConditions<C extends LogicalColumn> = {
  /** Lists that contain this value. */
  has?: Element<C>;
  /** Lists that contain at least one of these values. */
  hasSome?: readonly Element<C>[];
  /** Lists that contain all of these values. */
  hasEvery?: readonly Element<C>[];
  not?: null;
} & OrNull;
type Conditions<C extends LogicalColumn> = OrNull & {
  /** Rows with another value. Empty values never match, except with not: null. */
  not?: Value<C>;
  in?: readonly Scalar<C>[];
} & (C["kind"] extends "boolean"
  ? {}
  : { lt?: Scalar<C>; lte?: Scalar<C>; gt?: Scalar<C>; gte?: Scalar<C> }) &
  (C["kind"] extends "text"
    ? {
        contains?: string;
        startsWith?: string;
        /** Changes applied to both sides of contains and startsWith. */
        normalize?: Normalize;
      }
    : {});
type Sortable<S extends LogicalSchema> = {
  [K in keyof S]: S[K]["kind"] extends "list" ? never : K;
}[keyof S] &
  string;

/** Every condition must hold. */
export type Where<S extends LogicalSchema> = {
  [K in Sortable<S>]?: Value<S[K]> | Conditions<S[K]>;
} & {
  [K in Exclude<keyof S & string, Sortable<S>>]?:
    | ListConditions<S[K]>
    | (null extends Value<S[K]> ? null : never);
} & {
  /** At least one of these must hold. */
  OR?: readonly Where<S>[];
};
type Direction = "asc" | "desc";
export type OrderBy<S extends LogicalSchema> = { [K in Sortable<S>]?: Direction };
export type Query<S extends LogicalSchema, K extends keyof S & string = keyof S & string> = {
  where?: Where<S>;
  /** Empty values come last in both directions. */
  orderBy?: OrderBy<S> | readonly OrderBy<S>[];
  limit?: number;
  offset?: number;
  /** Columns to return. Default: every column. */
  select?: readonly K[];
};

type Plain = Record<string, unknown>;
type Test = (row: Plain) => boolean;

// Code point order, as in DuckDB. JavaScript compares UTF-16 units, which puts
// characters outside the basic plane before U+E000..U+FFFF.
const unit = (c: number) => (c >= 0xe000 ? c - 0x800 : c >= 0xd800 ? c + 0x2000 : c);
function compareText(a: string, b: string) {
  if (a === b) return 0;
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const x = a.charCodeAt(i),
      y = b.charCodeAt(i);
    if (x !== y) return unit(x) - unit(y);
  }
  return a.length - b.length;
}
/** Two values of one column, neither empty. */
function compare(a: unknown, b: unknown) {
  if (typeof a === "string") return compareText(a, b as string);
  const x = a as number | bigint | boolean | Date,
    y = b as typeof x;
  return x < y ? -1 : x > y ? 1 : 0;
}

function valid(kind: LogicalColumn["kind"], value: unknown) {
  if (kind === "text") return typeof value === "string";
  if (kind === "bytes" || kind === "struct") return false;
  if (kind === "integer" || kind === "real") return Number.isFinite(value);
  if (kind === "date" || kind === "timestamp")
    return value instanceof Date && Number.isFinite(value.getTime());
  return typeof value === kind;
}

const comparisons: Record<string, (order: number) => boolean> = {
  lt: (n) => n < 0,
  lte: (n) => n <= 0,
  gt: (n) => n > 0,
  gte: (n) => n >= 0,
};

const keyOf = (value: unknown) => (value instanceof Date ? value.getTime() : value);

/** Conditions on a column of lists. */
function listCondition(element: LogicalColumn, name: string, input: Plain): Test {
  const label = "where." + name;
  if (typeof input !== "object" || Array.isArray(input) || input instanceof Date)
    throw Error(`${name} is a list. Use { has: … }, { hasSome: […] } or { hasEvery: […] }`);
  const entries = Object.entries(input);
  if (!entries.length) throw Error(label + " has no condition");
  const tests = entries.map(([op, value]): Test => {
    const path = label + "." + op;
    if (op === "not" && value === null) return (row) => row[name] !== null;
    if (op !== "has" && op !== "hasSome" && op !== "hasEvery")
      throw Error("unknown condition " + path);
    if (op !== "has" && !Array.isArray(value)) throw Error(path + " must be an array");
    const wanted = (op === "has" ? [value] : (value as unknown[])).map((item) => {
      if (!valid(element.kind, item)) throw Error(`${path} must be ${element.kind}`);
      return keyOf(item);
    });
    return (row) => {
      if (row[name] === null) return false;
      const values = new Set((row[name] as unknown[]).map(keyOf));
      return op === "hasSome"
        ? wanted.some((item) => values.has(item))
        : wanted.every((item) => values.has(item));
    };
  });
  return (row) => tests.every((test) => test(row));
}

function condition(schema: LogicalSchema, name: string, input: unknown): Test {
  if (!Object.hasOwn(schema, name)) columnOf(schema, name);
  const column = schema[name];
  if (input === null) return (row) => row[name] === null;
  if (typeof input === "object" && Object.hasOwn(input, "orNull")) {
    const { orNull, ...rest } = input as Plain;
    // A false or unset flag would silently drop rows the caller meant to keep.
    if (orNull !== true) throw Error(`where.${name}.orNull must be true`);
    const test = condition(schema, name, rest);
    return (row) => row[name] === null || test(row);
  }
  if (column.kind === "list") return listCondition(column.element, name, input as Plain);
  const { kind } = column;
  const label = "where." + name;
  const check = (value: unknown, path: string) => {
    if (!valid(kind, value)) throw Error(`${path} must be ${kind}`);
    return value;
  };
  if (typeof input !== "object" || input instanceof Date) {
    const value = check(input, label);
    return (row) => row[name] !== null && compare(row[name], value) === 0;
  }
  const { normalize, ...rest } = input as Plain;
  const loose = kind === "text" && normalize !== undefined;
  const entries = Object.entries(loose ? rest : input);
  if (loose && !("contains" in rest) && !("startsWith" in rest))
    throw Error(label + ".normalize needs contains or startsWith");
  const spell = normalizer(loose ? (normalize as Normalize) : []);
  if (!entries.length) throw Error(label + " has no condition");
  const tests = entries.map(([op, value]): Test => {
    const path = label + "." + op;
    if (op === "not") {
      if (value === null) return (row) => row[name] !== null;
      check(value, path);
      return (row) => row[name] !== null && compare(row[name], value) !== 0;
    }
    if (op === "in") {
      if (!Array.isArray(value)) throw Error(path + " must be an array");
      const values = new Set(value.map((v) => keyOf(check(v, path))));
      return (row) => values.has(keyOf(row[name]));
    }
    if (kind === "text" && (op === "contains" || op === "startsWith")) {
      const text = spell(check(value, path) as string);
      return op === "contains"
        ? (row) => row[name] !== null && spell(row[name] as string).includes(text)
        : (row) => row[name] !== null && spell(row[name] as string).startsWith(text);
    }
    if (kind !== "boolean" && Object.hasOwn(comparisons, op)) {
      check(value, path);
      return (row) => row[name] !== null && comparisons[op](compare(row[name], value));
    }
    throw Error("unknown condition " + path);
  });
  return (row) => tests.every((test) => test(row));
}

function columnOf(schema: LogicalSchema, name: string) {
  if (!Object.hasOwn(schema, name))
    throw Error(`unknown column ${name}. Found: ${Object.keys(schema).join(", ")}`);
  if (schema[name].kind === "list") throw Error(name + " is a list and cannot be sorted");
  if (schema[name].kind === "bytes") throw Error(name + " is bytes and cannot be sorted");
  if (schema[name].kind === "struct") throw Error(name + " is a struct and cannot be sorted");
  return schema[name];
}

function filter(schema: LogicalSchema, where: object): Test {
  const tests = Object.entries(where).map(([name, input]): Test => {
    // Ignoring undefined would return every row when a variable is unset.
    if (input === undefined) throw Error(`where.${name} is undefined`);
    if (name !== "OR") return condition(schema, name, input);
    if (!Array.isArray(input)) throw Error("where.OR must be an array");
    const any = input.map((item) => filter(schema, item));
    return (row) => any.some((test) => test(row));
  });
  return (row) => tests.every((test) => test(row));
}

function sorter(schema: LogicalSchema, orderBy: object | readonly object[]) {
  const keys = (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap((item) =>
    Object.entries(item as Plain),
  );
  for (const [name, direction] of keys) {
    columnOf(schema, name);
    if (direction !== "asc" && direction !== "desc")
      throw Error(`orderBy.${name} must be asc or desc`);
  }
  if (!keys.length) return;
  return (a: Plain, b: Plain) => {
    for (const [name, direction] of keys) {
      const x = a[name],
        y = b[name];
      if (x === null || y === null) {
        if (x === y) continue;
        return x === null ? 1 : -1;
      }
      const order = compare(x, y);
      if (order) return direction === "asc" ? order : -order;
    }
    return 0;
  };
}

function count(value: number | undefined, name: string, fallback: number) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 0) throw Error(name + " must be 0 or more");
  return value;
}

/** Validate a request, then return the function that applies it to decoded rows. */
export function compileQuery<S extends LogicalSchema, K extends keyof S & string>(
  schema: S,
  { where = {}, orderBy = [], limit, offset, select, ...rest }: Query<S, K>,
) {
  const [unknown] = Object.keys(rest);
  if (unknown) throw Error("unknown query option " + unknown);
  const test = filter(schema, where);
  const order = sorter(schema, orderBy);
  const start = count(offset, "offset", 0);
  const end = start + count(limit, "limit", Infinity);
  for (const name of select ?? [])
    if (!Object.hasOwn(schema, name)) throw Error("unknown column " + name + " in select");
  return (rows: readonly Row<S>[]) => {
    const hits: Plain[] = [];
    if (end > start)
      for (const row of rows as readonly Plain[]) {
        if (!test(row)) continue;
        hits.push(row);
        if (!order && hits.length === end) break;
      }
    if (order) hits.sort(order);
    return hits
      .slice(start, end)
      .map((row) =>
        copyRow(select ? Object.fromEntries(select.map((name) => [name, row[name]])) : row),
      ) as Pick<Row<S>, K>[];
  };
}

/** Rows chosen by conditions passed at call time. Reads the whole table once. */
export function query<S extends LogicalSchema>(
  table: Table<S>,
  options: { order?: readonly string[] } = {},
) {
  const logical = table[schemaKey];
  if (Object.hasOwn(logical, "OR")) throw Error("query cannot be used with a column named OR");
  return {
    logical,
    prepare: (name: string, { rows }: PrepareContext) => ({ [name]: rows }),
    tables: (name: string): Record<string, Access> => ({
      [name]: { by: "all", order: options.order ?? [] },
    }),
    bind:
      (db: ReturnType<typeof open>, name: string, read: Read) =>
      async <K extends keyof S & string = keyof S & string>(request: Query<S, K> = {}) => {
        const run = compileQuery(logical, request);
        return run(await db.all<Row<S>>(read, name));
      },
  };
}
