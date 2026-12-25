import { SdbError } from "../../../../core/errors.js";
import type { parquetMetadata } from "hyparquet";
type Fields = ReturnType<typeof parquetMetadata>["schema"];
export type Columns = Record<string, readonly (readonly string[])[]>;
export function signature(fields: Fields) {
  return fields
    .slice(1)
    .map((c) => [c.name, c.type ?? "", c.converted_type ?? "", c.repetition_type ?? ""]);
}
export function validateColumns(
  fields: Fields,
  expected: Columns[string] | undefined,
  name: string,
) {
  if (expected && JSON.stringify(signature(fields)) !== JSON.stringify(expected))
    throw new SdbError("SDB_INCOMPATIBLE_INDEX", "incompatible columns " + name);
}
