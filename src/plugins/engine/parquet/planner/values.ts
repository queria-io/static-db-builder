import type { LogicalColumn, LogicalSchema } from "../../../../core/logical.js";

function decode(column: LogicalColumn, value: unknown, path: string): unknown {
  if (value === null && column.nullable) return null;
  switch (column.kind) {
    case "integer":
      if (Number.isSafeInteger(value)) return value;
      break;
    case "real":
      if (Number.isFinite(value)) return value;
      break;
    case "boolean":
    case "text":
      if (typeof value === (column.kind === "boolean" ? "boolean" : "string")) return value;
      break;
    case "bigint":
      if (typeof value === "bigint") return value;
      if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
      break;
    case "date":
    case "timestamp": {
      const d = typeof value === "string" ? new Date(value) : value;
      if (
        d instanceof Date &&
        Number.isFinite(d.getTime()) &&
        (typeof value !== "string" || d.toISOString() === value) &&
        (column.kind !== "date" || d.getTime() % 86400000 === 0)
      )
        return d;
      break;
    }
    case "bytes":
      if (value instanceof Uint8Array) return value;
      break;
    case "list":
      if (Array.isArray(value)) return value.map((v) => decode(column.element, v, path + "[]"));
      break;
  }
  throw Error("invalid " + column.kind + " value for " + path);
}

export function decodeRows<T>(rows: T[], schema: LogicalSchema | undefined, table: string): T[] {
  if (!schema) return rows;
  const fields = Object.entries(schema);
  for (const row of rows) {
    const record = row as Record<string, unknown>;
    for (const [name, column] of fields) {
      // hyparquet returns an own property with value undefined for a NULL list.
      // A missing column must still fail decoding.
      const value = record[name];
      const nullList = column.kind === "list" && value === undefined && Object.hasOwn(record, name);
      record[name] = decode(column, nullList ? null : value, table + "." + name);
    }
  }
  return rows;
}
