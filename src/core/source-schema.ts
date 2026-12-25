import type { DuckDBConnection } from "@duckdb/node-api";
import type { LogicalColumn, LogicalSchema } from "./logical.js";
import { identifier } from "./names.js";

const kinds = {
  VARCHAR: "text",
  BOOLEAN: "boolean",
  TINYINT: "integer",
  SMALLINT: "integer",
  INTEGER: "integer",
  BIGINT: "bigint",
  FLOAT: "real",
  DOUBLE: "real",
  DATE: "date",
  TIMESTAMP: "timestamp",
  "TIMESTAMP WITH TIME ZONE": "timestamp",
  BLOB: "bytes",
} as const;

/** The fields of STRUCT(a INTEGER, "b c" VARCHAR[]), or undefined when the text is not one. */
function fieldsOf(type: string): [name: string, type: string][] | undefined {
  if (!type.startsWith("STRUCT(") || !type.endsWith(")")) return;
  const fields: [string, string][] = [];
  let depth = 0;
  let quoted = false;
  let start = 7;
  const add = (end: number) => {
    const part = type.slice(start, end).trim();
    const [, name, bare, rest] = /^(?:"((?:[^"]|"")*)"|([^\s"]+))\s+(.+)$/s.exec(part) ?? [];
    if (rest === undefined) throw Error("Cannot read the type " + type);
    fields.push([name !== undefined ? name.replaceAll('""', '"') : bare, rest]);
    start = end + 1;
  };
  for (let i = 7; i < type.length - 1; i++) {
    const c = type[i];
    if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && !depth) add(i);
  }
  add(type.length - 1);
  return fields;
}

function column(type: string, nullable: boolean): LogicalColumn | undefined {
  if (type.endsWith("[]")) {
    const element = column(type.slice(0, -2), true);
    return element && { kind: "list", element, nullable };
  }
  const parts = fieldsOf(type);
  if (parts) {
    const fields: Record<string, LogicalColumn> = Object.create(null);
    for (const [name, inner] of parts) {
      const field = column(inner, true);
      if (!field || name === "__proto__") return;
      fields[name] = field;
    }
    return { kind: "struct", fields, nullable };
  }
  const kind = kinds[type as keyof typeof kinds];
  return kind && { kind, nullable };
}

export async function describe(db: DuckDBConnection, relation: string) {
  const result = await db.runAndReadAll("describe select * from " + relation);
  return result.getRows().map(([name, type, nullable]) => ({
    name: String(name),
    type: String(type),
    field: column(String(type), nullable !== "NO"),
  }));
}

export function expression(field: LogicalColumn, imports?: Set<string>): string {
  imports?.add(field.kind);
  const inner =
    field.kind === "list"
      ? expression(field.element, imports)
      : field.kind === "struct"
        ? "{ " +
          Object.entries(field.fields)
            .map(([name, item]) => JSON.stringify(name) + ": " + expression(item, imports))
            .join(", ") +
          " }"
        : "";
  const code = field.kind + "(" + inner + ")";
  if (!field.nullable) return code;
  imports?.add("nullable");
  return "nullable(" + code + ")";
}

// DuckDB reports all Parquet columns as nullable. Check the actual values in
// one aggregate; list items may be nullable independently of the list itself.
function invalid(field: LogicalColumn, value: string, depth = 0): string | undefined {
  const conditions = field.nullable ? [] : [value + " is null"];
  if (field.kind === "list") {
    const item = "item" + depth;
    const predicate = invalid(field.element, item, depth + 1);
    if (predicate) conditions.push(`len(list_filter(${value}, lambda ${item}: ${predicate})) > 0`);
  }
  if (field.kind === "struct")
    for (const [name, item] of Object.entries(field.fields)) {
      const predicate = invalid(item, `${value}."${identifierText(name)}"`, depth);
      if (predicate) conditions.push(`(${value} is not null and (${predicate}))`);
    }
  if (field.kind === "real") conditions.push("not isfinite(" + value + ")");
  if (field.kind === "date" || field.kind === "timestamp")
    conditions.push(`not isfinite(${value}) or abs(epoch(${value})) > 8640000000000`);
  if (field.kind === "timestamp") conditions.push(`epoch_us(${value}) % 1000 <> 0`);
  return conditions.join(" or ") || undefined;
}

const identifierText = (name: string) => name.replaceAll('"', '""');

function compatible(a: LogicalColumn, b: LogicalColumn): boolean {
  if (a.kind === "list") return b.kind === "list" && compatible(a.element, b.element);
  if (a.kind === "struct") {
    if (b.kind !== "struct") return false;
    const [x, y] = [Object.keys(a.fields), Object.keys(b.fields)];
    return x.length === y.length && x.every((k, i) => k === y[i] && compatible(a.fields[k], b.fields[k]));
  }
  return a.kind === b.kind;
}

export async function verifySource(
  db: DuckDBConnection,
  relation: string,
  name: string,
  fields: LogicalSchema,
) {
  const actual = new Map((await describe(db, relation)).map((c) => [c.name, c]));
  const checks = [];
  for (const [key, field] of Object.entries(fields)) {
    const input = actual.get(key);
    const label = name + "." + key + " expected " + expression(field);
    if (!input?.field || !compatible(field, input.field))
      throw Error(
        label +
          ", found " +
          (input?.type ?? "missing column") +
          ". Fix the source column name or cast it, or update the declaration.",
      );
    const test = invalid(field, '"' + identifier(key) + '"');
    if (test) checks.push({ test, label, type: input.type });
    actual.delete(key);
  }
  for (const extra of actual.values())
    throw Error(
      "Unexpected column " +
        name +
        "." +
        extra.name +
        " (" +
        extra.type +
        "). Declare it or remove it from the source.",
    );
  if (!checks.length) return;
  const sql = checks.map(({ test }) => "countif(" + test + ")").join(",");
  const [counts] = (await db.runAndReadAll("select " + sql + " from " + relation)).getRows();
  for (const [i, count] of counts.entries()) {
    if (Number(count) > 0)
      throw Error(
        checks[i].label +
          ", found " +
          checks[i].type +
          " with " +
          count +
          " rows with unexpected NULL, non-finite values, invalid dates or sub-millisecond timestamps. Use nullable() for missing values or convert the source.",
      );
  }
}
