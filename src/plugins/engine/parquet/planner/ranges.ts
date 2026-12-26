import { parseFile, SdbError } from "../../../../core/errors.js";
import type { RangeRead } from "../../../../core/read.js";
import { validateColumns, type Columns } from "./schema.js";
import { parquetMetadata, parquetReadObjects } from "hyparquet";

export type RangeIndex = {
  footer: string;
  groups: { min: string; max: string; offset: number; length: number }[];
};

// Parquet string statistics use unsigned UTF-8 byte order, equivalent to
// Unicode scalar order. JS string comparisons sort UTF-16 code units.
function compare(a: string, b: string) {
  for (let i = 0; i < Math.min(a.length, b.length); ) {
    const x = a.codePointAt(i)!,
      y = b.codePointAt(i)!;
    if (x !== y) return x - y;
    i += x > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

export async function readGroups<T>(
  index: RangeIndex,
  keys: readonly string[],
  path: string,
  read: RangeRead,
  expected?: Columns[string],
  numeric = false,
): Promise<T[]> {
  const runs: { first: number; last: number }[] = [];
  index.groups.forEach(({ min, max }, i) => {
    if (numeric) {
      const lo = BigInt(min),
        hi = BigInt(max);
      if (!keys.some((k) => BigInt(k) >= lo && BigInt(k) <= hi)) return;
    } else if (!keys.some((k) => compare(k, min) >= 0 && compare(k, max) <= 0)) return;
    const previous = runs.at(-1);
    if (previous && previous.last + 1 === i) previous.last = i;
    else runs.push({ first: i, last: i });
  });
  if (!runs.length) return [];
  const metadata = parquetMetadata(Uint8Array.from(atob(index.footer), (c) => c.charCodeAt(0)));
  validateColumns(metadata.schema, expected, path);
  if (metadata.row_groups.length !== index.groups.length) throw Error("row group count mismatch");

  const results = await Promise.all(
    runs.map(async ({ first, last }) => {
      const start = index.groups[first].offset;
      const tail = index.groups[last];
      const end = tail.offset + tail.length;
      const buffer = await read(path, start, end - start);
      if (buffer.byteLength !== end - start) throw new SdbError("SDB_READ_FAILED", "short range of " + path);
      const row_groups = metadata.row_groups.slice(first, last + 1);
      const num_rows = row_groups.reduce((n, g) => n + g.num_rows, 0n);
      // Preserve absolute offsets from the footer, but expose only the fetched bytes.
      return parseFile(path, () =>
        parquetReadObjects({
          utf8: false,
          metadata: { ...metadata, row_groups, num_rows },
          file: {
            byteLength: end,
            slice(from, to = end) {
              if (from < start || to > end) throw Error("Parquet range outside fetched group");
              return buffer.slice(from - start, to - start);
            },
          },
        }),
      );
    }),
  );
  return results.flat() as T[];
}
