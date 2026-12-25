import type { DuckDBConnection } from "@duckdb/node-api";
import type { LogicalColumn, LogicalSchema } from "./logical.js";
import { identifier } from "./names.js";
import { expression } from "./source-schema.js";
import type { SourceTable } from "./source.js";

const quote = (name: string) => '"' + identifier(name) + '"';
type Kind = "integer" | "real" | "boolean" | "date";
const types = { integer: "INTEGER", real: "DOUBLE", boolean: "BOOLEAN", date: "DATE" } as const;

// A column gets a type only when every value converts back to the same characters.
// 000042, 1.50 and 9007199254740993 therefore stay text.
const holds: Record<Kind, (c: string) => string> = {
  integer: (c) =>
    `(regexp_full_match(${c}, '0|-?[1-9][0-9]*') and try_cast(${c} as INTEGER) is not null)`,
  real: (c) =>
    `(regexp_full_match(${c}, '0|-?[1-9][0-9]*|-?(0|[1-9][0-9]*)\\.[0-9]*[1-9]') and length(replace(replace(${c}, '-', ''), '.', '')) <= 15)`,
  boolean: (c) => `(${c} in ('true', 'false'))`,
  date: (c) =>
    `(regexp_full_match(${c}, '[0-9]{4}-[0-9]{2}-[0-9]{2}') and try_cast(${c} as DATE) is not null)`,
};
const order = Object.keys(holds) as Kind[];
const looksNumeric = (c: string) => `regexp_full_match(${c}, '[-+]?[0-9][0-9,]*(\\.[0-9]*)?')`;

type Stats = {
  filled: number;
  missing: number;
  decimal: boolean;
  fits: Record<Kind, boolean>;
  sample?: string;
};

async function measure(db: DuckDBConnection, relation: string, name: string, untyped: boolean) {
  const c = quote(name);
  const fields = [`count(${c})`, `countif(${c} is null)`];
  if (untyped) {
    fields.push(`coalesce(bool_or(contains(${c}, '.')), false)`);
    // Rows without a value fit every type.
    for (const kind of order)
      fields.push(`coalesce(bool_and(${holds[kind](c)}) filter (${c} is not null), false)`);
    // Show one value that kept a column of numbers as text.
    fields.push(
      `case when bool_and(${looksNumeric(c)}) then min(${c}) filter (not ${holds.integer(c)} and not ${holds.real(c)}) end`,
      `case when bool_and(${looksNumeric(c)}) then max(${c}) end`,
    );
  }
  const [row] = (await db.runAndReadAll(`select ${fields.join(", ")} from ${relation}`)).getRows();
  const fits = Object.fromEntries(order.map((k, i) => [k, untyped && row[i + 3] === true]));
  const sample = untyped ? (row[order.length + 3] ?? row[order.length + 4]) : null;
  return {
    filled: Number(row[0]),
    missing: Number(row[1]),
    decimal: row[2] === true,
    fits,
    sample: sample === null ? undefined : String(sample),
  } as Stats;
}

export type Resolved = {
  schema: LogicalSchema;
  relation: string;
  report: string[];
  /** Differences from the previous types that need the owner's decision. */
  changes: string[];
};

/** Decide column types, keeping the previously generated ones while the data still fits. */
export async function resolveColumns(
  db: DuckDBConnection,
  table: string,
  source: SourceTable,
  previous: LogicalSchema | undefined,
  select: readonly string[] | undefined,
): Promise<Resolved> {
  const found = new Map(source.schema.map((c) => [c.name, c]));
  // The generated file lists the columns, and their order is part of the contract that apps follow.
  // Keep the order of the last build, so that a source that reorders its columns stays the same index.
  const kept = Object.keys(previous ?? {}).filter((name) => found.has(name));
  const names = select ?? [...kept, ...[...found.keys()].filter((name) => !kept.includes(name))];
  if (!names.length || new Set(names).size !== names.length)
    throw Error("Select each column of " + table + " once");
  const schema: LogicalSchema = Object.create(null);
  const report: string[] = [];
  const changes: string[] = [];
  const casts: string[] = [];
  for (const name of names) {
    const column = found.get(name);
    if (!column) {
      // A column dropped from the source while the app still uses it.
      if (previous && Object.hasOwn(previous, name)) {
        changes.push(`${table}.${name}: missing from the source`);
        continue;
      }
      throw Error(`Unknown column ${table}.${name}. Found: ${[...found.keys()].join(", ")}`);
    }
    if (name === "__proto__") throw Error("Rename column " + name);
    try {
      identifier(name);
    } catch {
      throw Error(
        `Rename column ${JSON.stringify(name)} of ${table} in the source, or leave it out with select. Use letters, digits and _.`,
      );
    }
    const untyped = source.untyped?.includes(name) ?? false;
    const explicit = !!source.untyped && !untyped;
    if (!column.field)
      throw Error(
        `Unsupported type ${column.type} in ${table}.${name}. Cast it in the source, or leave it out with select.`,
      );
    const stats = await measure(db, source.relation, name, untyped);
    const before = previous && Object.hasOwn(previous, name) ? previous[name] : undefined;
    let field: LogicalColumn = { ...column.field };
    const notes: string[] = [];
    if (untyped) {
      const kept =
        before && (before.kind === "text" || !stats.filled || stats.fits[before.kind as Kind]);
      const kind = kept
        ? before.kind
        : (order.find((k) => stats.fits[k] && (k !== "real" || stats.decimal)) ?? "text");
      field = { kind, nullable: false } as LogicalColumn;
      if (kind === "text" && !before && stats.sample !== undefined)
        notes.push(
          `kept as text because numbers would change ${JSON.stringify(stats.sample)}. Set types in csv() to convert it`,
        );
      if (!stats.filled && !before) notes.push("no values, so read as text");
    }
    field.nullable = stats.missing > 0 || !!before?.nullable;
    if (before && expression(before) !== expression(field)) {
      const change = `${table}.${name}: ${expression(before)} -> ${expression(field)}`;
      if (explicit && before.kind !== field.kind) report.push(change);
      else changes.push(change);
    }
    if (previous && !before && !select) changes.push(`${table}.${name}: new column`);
    schema[name] = field;
    report.push(
      `${table}.${name}  ${expression(field)}${notes.length ? "  warning: " + notes.join(". ") : ""}`,
    );
    casts.push(
      untyped && field.kind in types
        ? `cast(${quote(name)} as ${types[field.kind as Kind]}) as ${quote(name)}`
        : quote(name),
    );
  }
  if (previous && !select)
    for (const name of Object.keys(previous))
      if (!found.has(name)) changes.push(`${table}.${name}: missing from the source`);
  return {
    schema,
    report,
    changes,
    relation: `(select ${casts.join(", ") || "*"} from ${source.relation})`,
  };
}
