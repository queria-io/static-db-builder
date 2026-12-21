import { readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deepStrictEqual } from "node:assert/strict";
import { parquetReadObjects } from "hyparquet";
import { decompress } from "fzstd";
import { decodeRows } from "./values.js";
import type { Layout } from "./reader.js";
const compressors = { ZSTD: (data: Uint8Array) => decompress(data) };

// Reuse the verified partitions and row order. Convert one file at a time,
// never the entire dataset, and audit the actual published bytes separately.
export async function writeJson(
  out: string,
  paths: Iterable<string>,
  manifest: Layout,
  limit: number,
) {
  if (manifest.ranges)
    throw Error("JSON cannot serve Parquet ranges; choose parquet or increase maxFiles");
  for (const path of paths) {
    if (!path.endsWith(".parquet")) continue;
    const name = path.split(/[/.]/)[0];
    const schema = manifest.logical?.[name];
    const table = manifest.tables[name];

    const input = join(out, path);
    const bytes = await readFile(input);
    const rows = decodeRows(
      await parquetReadObjects({ file: Uint8Array.from(bytes).buffer, compressors }),
      schema,
      name,
    );
    const json = JSON.stringify(rows, (_, v) => (typeof v === "bigint" ? v.toString() : v));
    if (
      table.kind === "hash" &&
      Buffer.byteLength(json) > limit &&
      new Set(rows.map((r) => r[table.key])).size > 1
    )
      throw Error("JSON lookup byte budget: " + path + "; increase buckets or choose parquet");
    const output = input.slice(0, -8) + ".json";
    await writeFile(output, json, { flag: "wx" });
    const restored = decodeRows(JSON.parse(await readFile(output, "utf8")), schema, name);
    deepStrictEqual(restored, rows);
    await unlink(input);
  }
  delete manifest.zstd;
}
