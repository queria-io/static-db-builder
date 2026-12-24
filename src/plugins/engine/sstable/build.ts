import { mkdir, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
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
  const result = await db.stream(
    `select ${quote(key)}::varchar as k, json_array(${values.join(", ")})::varchar as v
     from ${relation} order by ${quote(key)}, v`,
  );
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
