import { SdbError } from "../../../core/errors.js";
import type { LogicalColumn, LogicalSchema } from "../../../core/logical.js";
import type { Index } from "./access.js";
import type { Layout } from "./planner/reader.js";

export function contracts(
  indexes: Record<string, unknown>,
  auxiliary: Record<string, unknown> = {},
) {
  const schemas: Record<string, LogicalSchema> = Object.create(null);
  for (const [name, raw] of Object.entries(auxiliary)) {
    const { logical } = raw as { logical?: LogicalSchema };
    if (logical) schemas[name] = logical;
  }
  for (const [name, raw] of Object.entries(indexes)) {
    const index = raw as Index & { logical?: LogicalSchema };
    if (!index.logical) continue;
    for (const [key, access] of Object.entries(index.tables(name))) {
      const schema = (access.by !== "all" && access.logical) || index.logical;
      schemas[key] = schema;
    }
  }
  return schemas;
}

function same(a: LogicalColumn, b?: LogicalColumn): boolean {
  return (
    !!b &&
    a.kind === b.kind &&
    a.nullable === b.nullable &&
    (a.kind !== "list" || (b.kind === "list" && same(a.element, b.element))) &&
    (a.kind !== "struct" ||
      (b.kind === "struct" &&
        Object.keys(a.fields).join("\0") === Object.keys(b.fields).join("\0") &&
        Object.entries(a.fields).every(([name, field]) => same(field, b.fields[name]))))
  );
}
export function verifyContracts(expected: Record<string, LogicalSchema>, manifest: Layout) {
  for (const [name, columns] of Object.entries(expected)) {
    if (!Object.hasOwn(manifest.tables, name)) continue; // optional auxiliary, already checked by verifyLayout
    const found = manifest.logical?.[name];
    if (!found || Object.keys(found).length !== Object.keys(columns).length)
      throw new SdbError("SDB_INCOMPATIBLE_INDEX", 
        "incompatible logical schema for " + name + "; rebuild with the current declaration",
      );
    for (const [key, col] of Object.entries(columns)) {
      if (!same(col, found[key]))
        throw new SdbError("SDB_INCOMPATIBLE_INDEX", 
          "incompatible logical column " +
            name +
            "." +
            key +
            "; rebuild with the current declaration",
        );
    }
  }
}
