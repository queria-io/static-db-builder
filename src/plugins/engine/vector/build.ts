import { mkdir, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import type { SeparateOutput } from "../../../core/engine.js";
import { json, quote } from "../../../core/json-row.js";
import type { LogicalSchema } from "../../../core/logical.js";
import type { BlockIndex, Layout, Nearest } from "./client.js";

/**
 * Size of a block of rows before compression. A search reads one block for each row it returns,
 * unless they share a block.
 */
const blockBytes = 16 * 1024;

async function writeSearch(
  { db, rows: relation, limits }: SeparateOutput,
  logical: LogicalSchema,
  { column, metric }: Nearest,
  out: string,
) {
  const vector = quote(column);
  const [[rows, missing, shortest, longest, invalid, zero]] = (
    await db.runAndReadAll(
      `select count(*), count(*) filter (${vector} is null), min(len(${vector})), max(len(${vector})),
         count(*) filter (list_bool_or(list_transform(${vector}, lambda x: x is null or isnan(x::double) or abs(x::double) > 3.4028234e38))),
         count(*) filter (list_bool_and(list_transform(${vector}, lambda x: try_cast(x as float) = 0)))
       from ${relation}`,
    )
  ).getRows();
  if (Number(missing)) throw Error(`null vector in ${column}. Filter out rows without a vector.`);
  if (Number(rows) && Number(shortest) !== Number(longest))
    throw Error(`${column} holds vectors of ${shortest} to ${longest} numbers, expected one length`);
  if (Number(invalid)) throw Error(`${column} holds a vector with NULL, NaN, infinity or a number too large for 32 bits`);
  if (metric === "cosine" && Number(zero))
    throw Error(`${column} holds a zero vector, which has no cosine distance. Vectors are stored in 32 bits`);
  const dimensions = Number(shortest ?? 0);
  if (Number(rows) && !dimensions) throw Error(`${column} holds empty vectors`);
  if (Number(rows) * dimensions * 4 > limits.maxFile)
    throw Error(
      `${column}: ${rows} vectors of ${dimensions} numbers do not fit in one file of the host`,
    );

  const others = Object.entries(logical).filter(([name]) => name !== column);
  const values = others.map(([name, type]) => json(type, quote(name)));
  // The order decides which row comes first at the same distance, so it must not depend on the source.
  const result = await db.stream(
    `select ${vector}::float[] as e, json_array(${values.join(", ")})::varchar as v
     from ${relation} order by v, ${vector}::varchar`,
  );
  const index: BlockIndex = { starts: [], lengths: [] };
  const vectors = await open(join(out, "vectors.bin"), "w");
  const file = await open(join(out, "rows.bin"), "w");
  let pending: string[] = [];
  let size = 0;
  let written = 0;
  async function flush() {
    if (!pending.length) return;
    const data = zstdCompressSync("[" + pending.join(",") + "]");
    await file.writeFile(data);
    index.starts.push(written);
    index.lengths.push(data.length);
    written += pending.length;
    pending = [];
    size = 0;
  }
  try {
    for (;;) {
      const chunk = await result.fetchChunk();
      if (!chunk?.rowCount) break;
      const lists = chunk.getColumnVector(0).toArray() as unknown as { items: number[] }[];
      const numbers = new Float32Array(chunk.rowCount * dimensions);
      lists.forEach(({ items }, row) => numbers.set(items, row * dimensions));
      await vectors.writeFile(new Uint8Array(numbers.buffer));
      for (const row of chunk.getColumnValues(1) as string[]) {
        pending.push(row);
        size += Buffer.byteLength(row) + 1;
        if (size >= blockBytes) await flush();
      }
    }
    await flush();
  } finally {
    await vectors.close();
    await file.close();
  }
  await writeFile(join(out, "index.zst"), zstdCompressSync(JSON.stringify(index)));
  return { rows: Number(rows), dimensions };
}

/** Writes the vectors, and the other columns of the rows in the same order, for each search. */
export async function writeVectors(
  context: SeparateOutput,
  logical: LogicalSchema,
  searches: Record<string, Nearest>,
): Promise<Layout> {
  if (!context.limits.range)
    throw Error("The vector engine needs a host that serves parts of a file, such as objectStorage()");
  const layout: Layout = {};
  for (const [id, search] of Object.entries(searches)) {
    const out = join(context.out, id);
    await mkdir(out);
    layout[id] = await writeSearch(context, logical, search, out);
  }
  return layout;
}
