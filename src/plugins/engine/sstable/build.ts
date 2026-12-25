import { mkdir, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import type { DuckDBValue } from "@duckdb/node-api";
import type { SeparateOutput } from "../../../core/engine.js";
import type { LogicalColumn, LogicalSchema } from "../../../core/logical.js";
import type { BlockIndex } from "./client.js";

/**
 * Size of a block before compression. Smaller blocks make each search read less, and make the
 * index, which a client reads whole before its first search, larger.
 */
const blockBytes = 128 * 1024;

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';

/** SQL for a value that JSON can hold without losing digits. */
function json(column: LogicalColumn, value: string, depth = 0): string {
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

/** Compresses rows into blocks. Splits a block that one search may not read. */
function* pack(rows: string[], limit: number): Generator<{ rows: number; data: Uint8Array }> {
  const data = zstdCompressSync("[" + rows.join(",") + "]");
  if (data.length <= limit || rows.length === 1) {
    yield { rows: rows.length, data };
    return;
  }
  const half = rows.length >> 1;
  yield* pack(rows.slice(0, half), limit);
  yield* pack(rows.slice(half), limit);
}

/** Rough size of a value as JSON text. */
function width(column: LogicalColumn, value: string): string {
  if (column.kind === "text") return `coalesce(strlen(${value}), 0)`;
  if (column.kind === "bytes") return `coalesce(octet_length(${value}) * 4 // 3, 0)`;
  if (column.kind === "list" || column.kind === "struct")
    return `coalesce(strlen(${value}::varchar), 0)`;
  return "8";
}

// DuckDB keeps large values in memory while it sorts, so one sort of a table
// of large rows runs out of memory. Small rows spill to disk and need no ranges.
const sizes = { largeRow: 8 * 1024, largeTable: 512 * 1024 * 1024, rangeBytes: 128 * 1024 * 1024 };

/** Key ranges to sort one at a time, or undefined when one sort holds the table. */
export async function keyRanges(
  db: SeparateOutput["db"],
  relation: string,
  logical: LogicalSchema,
  key: string,
  { largeRow, largeTable, rangeBytes } = sizes,
): Promise<[DuckDBValue, DuckDBValue][] | undefined> {
  const bytes = Object.entries(logical)
    .map(([name, column]) => width(column, quote(name)))
    .join(" + ");
  const [[rows, total]] = (
    await db.runAndReadAll(`select count(*), coalesce(sum(${bytes}), 0) from ${relation}`)
  ).getRows();
  if (Number(total) < largeTable || Number(total) < Number(rows) * largeRow) return;
  const result = await db.stream(
    `select ${quote(key)}, sum(${bytes}) from ${relation} group by 1 order by 1`,
  );
  const ranges: [DuckDBValue, DuckDBValue][] = [];
  let first: DuckDBValue = null;
  let last: DuckDBValue = null;
  let size = 0;
  for (;;) {
    const chunk = await result.fetchChunk();
    if (!chunk?.rowCount) break;
    for (const [value, sum] of chunk.getRows()) {
      if (!size) first = value;
      last = value;
      size += Number(sum);
      if (size >= rangeBytes) {
        ranges.push([first, last]);
        size = 0;
      }
    }
  }
  if (size) ranges.push([first, last]);
  return ranges;
}

async function writeSorted(
  { db, rows: relation, limits }: SeparateOutput,
  logical: LogicalSchema,
  key: string,
  out: string,
) {
  if (logical[key].nullable) {
    const found = await db.runAndReadAll(
      `select 1 from ${relation} where ${quote(key)} is null limit 1`,
    );
    if (found.currentRowCount)
      throw Error(`null key in ${key}. Filter out NULL keys or supply a non-null value.`);
  }
  const values = Object.entries(logical).map(([name, column]) => json(column, quote(name)));
  const select = `select ${quote(key)}::varchar as k, json_array(${values.join(", ")})::varchar as v
     from ${relation}`;
  const order = ` order by ${quote(key)}, v`;
  const ranges = await keyRanges(db, relation, logical, key);
  const index: BlockIndex = { keys: [], lengths: [] };
  const file = await open(join(out, "data.sst"), "w");
  let keys: string[] = [];
  let rows: string[] = [];
  let size = 0;
  async function flush() {
    if (!rows.length) return;
    let start = 0;
    for (const block of pack(rows, limits.maxReadBytes)) {
      await file.writeFile(block.data);
      index.keys.push(logical[key].kind === "integer" ? Number(keys[start]) : keys[start]);
      index.lengths.push(block.data.length);
      start += block.rows;
    }
    keys = [];
    rows = [];
    size = 0;
  }
  try {
    for (const range of ranges ?? [undefined]) {
      const result = range
        ? await db.stream(
            `${select} where ${quote(key)} between $1 and $2${order}`,
            range,
          )
        : await db.stream(select + order);
      for (;;) {
        const chunk = await result.fetchChunk();
        if (!chunk?.rowCount) break;
        const chunkKeys = chunk.getColumnValues(0) as string[];
        for (const [i, row] of (chunk.getColumnValues(1) as string[]).entries()) {
          keys.push(chunkKeys[i]);
          rows.push(row);
          size += Buffer.byteLength(row) + 1;
          if (size >= blockBytes) await flush();
        }
      }
    }
    await flush();
  } finally {
    await file.close();
  }
  await writeFile(join(out, "index.zst"), zstdCompressSync(JSON.stringify(index)));
}

/** Writes the rows once for each search, sorted by its key. */
export async function writeTable(
  context: SeparateOutput,
  logical: LogicalSchema,
  keys: Record<string, string>,
) {
  if (!context.limits.range)
    throw Error(
      "The sstable engine needs a host that serves parts of a file, such as objectStorage()",
    );
  for (const [id, key] of Object.entries(keys)) {
    const out = join(context.out, id);
    await mkdir(out);
    await writeSorted(context, logical, key, out);
  }
}
