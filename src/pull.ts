import { writeFile } from "node:fs/promises";
import type { DuckDBConnection } from "@duckdb/node-api";
import type { LogicalColumn, LogicalSchema } from "./logical.js";
import { identifier } from "./planner/layout.js";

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
} as const;

function column(type: string, nullable: boolean): LogicalColumn | undefined {
  if (type.endsWith("[]")) {
    const element = column(type.slice(0, -2), true);
    return element && { kind: "list", element, nullable };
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

function expression(field: LogicalColumn, imports?: Set<string>): string {
  imports?.add(field.kind);
  const inner = field.kind === "list" ? expression(field.element, imports) : "";
  const code = field.kind + "(" + inner + ")";
  if (!field.nullable) return code;
  imports?.add("nullable");
  return "nullable(" + code + ")";
}

export async function writeDeclaration(db: DuckDBConnection, relation: string) {
  const imports = new Set(["table"]);
  const lines = (await describe(db, relation)).map(({ name, type, field }) => {
    if (!field || name === "__proto__")
      throw Error(
        "Unsupported column " +
          name +
          " (" +
          type +
          "). Rename or cast it in the source before sdb pull.",
      );
    return "  " + identifier(name) + ": " + expression(field, imports) + ",";
  });
  const code = [
    "import { " + [...imports].sort().join(", ") + ' } from "static-db-builder";',
    "",
    "export const columns = table({",
    ...lines,
    "});",
    "",
  ].join("\n");
  try {
    await writeFile("sdb.schema.ts", code, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw Error("sdb.schema.ts already exists. Edit your declaration directly.");
    throw error;
  }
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
  if (field.kind === "real") conditions.push("not isfinite(" + value + ")");
  if (field.kind === "date" || field.kind === "timestamp")
    conditions.push(`not isfinite(${value}) or abs(epoch(${value})) > 8640000000000`);
  if (field.kind === "timestamp") conditions.push(`epoch_us(${value}) % 1000 <> 0`);
  return conditions.join(" or ") || undefined;
}

function compatible(a: LogicalColumn, b: LogicalColumn): boolean {
  if (a.kind === "list") return b.kind === "list" && compatible(a.element, b.element);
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
