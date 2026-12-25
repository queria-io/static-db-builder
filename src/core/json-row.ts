import type { LogicalColumn } from "./logical.js";

// Rows as JSON arrays, for engines that keep rows in their own files.

export const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';

/** SQL for a value that JSON can hold without losing digits. */
export function json(column: LogicalColumn, value: string, depth = 0): string {
  switch (column.kind) {
    case "bigint":
      return `${value}::varchar`;
    case "real":
      return `${value}::double`;
    case "date":
    case "timestamp":
      return `epoch_ms(${value})`;
    case "bytes":
      return `to_base64(${value})`;
    case "struct": {
      const fields = Object.entries(column.fields).map(
        ([name, field]) => `${quote(name)} := ${json(field, `${value}.${quote(name)}`, depth)}`,
      );
      return `case when ${value} is null then null else struct_pack(${fields.join(", ")}) end`;
    }
    case "list": {
      const item = "x" + depth;
      return `list_transform(${value}, lambda ${item}: ${json(column.element, item, depth + 1)})`;
    }
    default:
      return value;
  }
}

/** Reverses the conversion that json() makes. */
export function decode(column: LogicalColumn, value: unknown): unknown {
  if (value === null) return null;
  switch (column.kind) {
    case "bigint":
      return BigInt(value as string);
    case "date":
    case "timestamp":
      return new Date(value as number);
    case "bytes":
      return Uint8Array.from(atob(value as string), (c) => c.charCodeAt(0));
    case "list":
      return (value as unknown[]).map((item) => decode(column.element, item));
    case "struct":
      return Object.fromEntries(
        Object.entries(column.fields).map(([name, field]) => [
          name,
          decode(field, (value as Record<string, unknown>)[name] ?? null),
        ]),
      );
    default:
      return value;
  }
}
