import { parquetMetadata } from "hyparquet";
import type { RangeIndex } from "./ranges.js";

export function rangeIndex(data: Uint8Array, key: string): RangeIndex {
  const metadata = parquetMetadata(data);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const footerAt = data.length - 8 - view.getUint32(data.length - 8, true);
  const groups = metadata.row_groups.map(({ columns }) => {
    let offset = footerAt,
      end = 0;
    let min: unknown, max: unknown;
    for (const { meta_data: col } of columns) {
      if (!col) throw Error("missing column metadata");
      const start = Number(col.dictionary_page_offset || col.data_page_offset);
      offset = Math.min(offset, start);
      end = Math.max(end, start + Number(col.total_compressed_size));
      if (col.path_in_schema.length === 1 && col.path_in_schema[0] === key) {
        min = col.statistics?.min_value;
        max = col.statistics?.max_value;
      }
    }
    // Preserve INT64 exactly in JSON; the declared key type selects numeric ordering.
    if (
      (typeof min === "bigint" && typeof max === "bigint") ||
      (typeof min === "number" &&
        typeof max === "number" &&
        Number.isSafeInteger(min) &&
        Number.isSafeInteger(max))
    ) {
      min = String(min);
      max = String(max);
    }
    if (typeof min !== "string" || typeof max !== "string")
      throw Error("missing Parquet key bounds for " + key);
    if (offset < 4 || end <= offset || end > footerAt) throw Error("invalid row group range");
    return { min, max, offset, length: end - offset };
  });
  // Keep the standard Thrift footer, including its length and magic, for hyparquet.
  return { groups, footer: Buffer.from(data.subarray(footerAt)).toString("base64") };
}
