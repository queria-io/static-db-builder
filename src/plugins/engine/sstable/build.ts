import { mkdir, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { constants, zstdCompressSync } from "node:zlib";
import type { DuckDBValue } from "@duckdb/node-api";
import type { SeparateOutput } from "../../../core/engine.js";
import type { LogicalColumn, LogicalSchema } from "../../../core/logical.js";
import { json, quote } from "../../../core/json-row.js";
import type { BlockIndex, RootIndex } from "./client.js";

/** Size of a block before compression. A search reads and parses whole blocks. */
const blockBytes = 16 * 1024;
/** Size of an index page before compression. */
const pageBytes = 16 * 1024;
/** A larger index is split into pages, which cost the first search one more request. */
const wholeIndex = 128 * 1024;

/** Splits a large index into pages, and returns the index of the pages. */
export function paged(index: BlockIndex, size = { pageBytes, wholeIndex }) {
  if (JSON.stringify(index).length <= size.wholeIndex) return { root: index as RootIndex, pages: [] };
  const root = { keys: [], lengths: [], blocks: [0] } as Required<RootIndex>;
  const pages: Uint8Array[] = [];
  let start = 0;
  let bytes = 0;
  let from = 0;
  for (const [i, key] of index.keys.entries()) {
    bytes += JSON.stringify(key).length + String(index.lengths[i]).length + 2;
    from += index.lengths[i];
    if (bytes < size.pageBytes && i < index.keys.length - 1) continue;
    const page = {
      keys: index.keys.slice(start, i + 1),
      lengths: index.lengths.slice(start, i + 1),
    } satisfies BlockIndex;
    const data = zstdCompressSync(JSON.stringify(page));
    pages.push(data);
    root.keys.push(index.keys[start]);
    root.lengths.push(data.length);
    root.blocks.push(from);
    start = i + 1;
    bytes = 0;
  }
  return { root, pages };
}

/** Compresses rows into blocks. Splits a block that one search may not read. */
function* pack(
  rows: string[],
  limit: number,
  level?: number,
): Generator<{ rows: number; data: Uint8Array }> {
  const data = zstdCompressSync(
    "[" + rows.join(",") + "]",
    level === undefined ? undefined : { params: { [constants.ZSTD_c_compressionLevel]: level } },
  );
  if (data.length <= limit || rows.length === 1) {
    yield { rows: rows.length, data };
    return;
  }
  const half = rows.length >> 1;
  yield* pack(rows.slice(0, half), limit, level);
  yield* pack(rows.slice(half), limit, level);
}

/** Rough size of a value as JSON text. */
function width(column: LogicalColumn, value: string): string {
  if (column.kind === "text") return `coalesce(strlen(${value}), 0)`;
  if (column.kind === "bytes") return `coalesce(octet_length(${value}) * 4 // 3, 0)`;
  if (column.kind === "list" || column.kind === "struct")
    return `coalesce(strlen(${value}::varchar), 0)`;
  return "8";
}

const mebibyte = 1024 * 1024;
/** Exported for tests, which lower the sizes to sort a small table the same way. */
export const sortSizes = {
  // DuckDB keeps large values in memory while it sorts, so one sort of a table of large rows runs
  // out of memory. The sizes of these rows can differ a lot, so the ranges come from every key.
  largeRow: 8 * 1024,
  largeTable: 512 * mebibyte,
  rangeBytes: 128 * mebibyte,
  // Small rows spill to disk, and one sort of a large table spills more than the table. Each range
  // scans the table again, so the ranges are larger, and a sample is enough to choose them.
  longTable: 1024 * mebibyte,
  longRangeBytes: 512 * mebibyte,
};
const sampleRows = 20_000;

/**
 * Keys that divide the table into ranges to sort one at a time. Each one starts a range. Empty when
 * one sort holds the table.
 */
export async function splitKeys(
  db: SeparateOutput["db"],
  relation: string,
  logical: LogicalSchema,
  key: string,
  { largeRow, largeTable, rangeBytes, longTable, longRangeBytes } = sortSizes,
): Promise<DuckDBValue[]> {
  const bytes = Object.entries(logical)
    .map(([name, column]) => width(column, quote(name)))
    .join(" + ");
  const [[rows, sum]] = (
    await db.runAndReadAll(`select count(*), coalesce(sum(${bytes}), 0) from ${relation}`)
  ).getRows();
  const total = Number(sum);
  if (total < Number(rows) * largeRow) {
    if (total < longTable) return [];
    const count = Math.ceil(total / longRangeBytes);
    const sample = (
      await db.runAndReadAll(
        `select k from (select ${quote(key)} as k from ${relation}
           using sample reservoir(${sampleRows} rows) repeatable (1)) order by k`,
      )
    ).getRows();
    const starts = Array.from(
      { length: count - 1 },
      (_, i) => sample[Math.floor(((i + 1) * sample.length) / count)][0],
    );
    // A key of many rows can come up more than once.
    return [...new Set(starts)];
  }
  if (total < largeTable) return [];
  const result = await db.stream(
    `select ${quote(key)}, sum(${bytes}) from ${relation} group by 1 order by 1`,
  );
  const starts: DuckDBValue[] = [];
  let size = 0;
  for (;;) {
    const chunk = await result.fetchChunk();
    if (!chunk?.rowCount) break;
    for (const [value, sum] of chunk.getRows()) {
      if (size >= rangeBytes) {
        starts.push(value);
        size = 0;
      }
      size += Number(sum);
    }
  }
  return starts;
}

async function writeSorted(
  { db, rows: relation, limits }: SeparateOutput,
  logical: LogicalSchema,
  key: string,
  out: string,
  level?: number,
) {
  if (logical[key].nullable) {
    const found = await db.runAndReadAll(
      `select 1 from ${relation} where ${quote(key)} is null limit 1`,
    );
    if (found.currentRowCount)
      throw Error(`null key in ${key}. Filter out NULL keys or supply a non-null value.`);
  }
  const values = Object.entries(logical).map(([name, column]) => json(column, quote(name)));
  const select = `select ${quote(key)}::varchar, json_array(${values.join(", ")})::varchar
     from ${relation}`;
  // Output aliases would shadow source keys named k or v in ORDER BY.
  const order = ` order by ${quote(key)}, 2`;
  const starts = await splitKeys(db, relation, logical, key);
  const index: BlockIndex = { keys: [], lengths: [] };
  let root: RootIndex;
  const file = await open(join(out, "data.sst"), "w");
  let keys: string[] = [];
  let rows: string[] = [];
  let size = 0;
  async function flush() {
    if (!rows.length) return;
    let start = 0;
    for (const block of pack(rows, limits.maxReadBytes, level)) {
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
    for (let i = 0; i <= starts.length; i++) {
      const bounds = [
        ...(i ? [{ test: ">=", value: starts[i - 1] }] : []),
        ...(i < starts.length ? [{ test: "<", value: starts[i] }] : []),
      ];
      const where = bounds.map(({ test }, n) => `${quote(key)} ${test} $${n + 1}`).join(" and ");
      const result = await db.stream(
        select + (where && " where " + where) + order,
        bounds.map(({ value }) => value),
      );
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
    const split = paged(index);
    root = split.root;
    for (const page of split.pages) await file.writeFile(page);
  } finally {
    await file.close();
  }
  await writeFile(join(out, "index.zst"), zstdCompressSync(JSON.stringify(root)));
}

/** Writes the rows once for each search, sorted by its key. */
export async function writeTable(
  context: SeparateOutput,
  logical: LogicalSchema,
  keys: Record<string, string>,
  levels: Record<string, number | undefined>,
) {
  if (!context.limits.range)
    throw Error(
      "The sstable engine needs a host that serves parts of a file, such as objectStorage()",
    );
  for (const [id, key] of Object.entries(keys)) {
    const out = join(context.out, id);
    await mkdir(out);
    await writeSorted(context, logical, key, out, levels[id]);
  }
}
