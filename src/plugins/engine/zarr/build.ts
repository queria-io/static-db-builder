import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import type { SeparateOutput } from "../../../core/engine.js";
import { quote } from "../../../core/json-row.js";
import { encodeEmpty } from "../../../core/empty.js";
import { chunkNumber, chunksOf } from "./chunks.js";
import { chooseChunks } from "./size.js";
import type { Grid, Layout } from "./client.js";

// The manifest has one bit for each chunk. Every client reads it first.
const maxChunks = 2 ** 23;
// Rows whose chunks are compressed to choose a chunk size.
const sampleRows = 16;

type Rows = Pick<SeparateOutput, "db" | "rows">;
const keysOf = (names: readonly string[], sides: readonly number[]) =>
  names.map((name, i) => `${name} // ${sides[i]}`);

/** The chunks that have rows, in order. `where` can leave some out. */
async function* packed(
  { db, rows }: Rows,
  value: string,
  names: readonly string[],
  sides: readonly number[],
  where = "true",
) {
  const keys = keysOf(names, sides);
  const inside = names.map((name, i) => `${name} % ${sides[i]}`);
  const result = await db.stream(
    `select ${keys.join(", ")}, ${inside.join(", ")}, ${quote(value)}::float
     from ${rows} where ${where} order by ${keys.map((_, i) => i + 1).join(", ")}`,
  );
  const empty = () => new Float32Array(sides.reduce((a, b) => a * b, 1)).fill(NaN);
  const pack = (at: number[], data: Float32Array) => ({
    at,
    bytes: zstdCompressSync(new Uint8Array(data.buffer)),
  });
  let at: number[] | undefined;
  let data = empty();
  for (;;) {
    const chunk = await result.fetchChunk();
    if (!chunk?.rowCount) break;
    for (const row of chunk.getRows()) {
      const next = row.slice(0, names.length).map(Number);
      if (at?.some((n, i) => n !== next[i])) {
        yield pack(at, data);
        data = empty();
      }
      at = next;
      let cell = 0;
      for (let i = 0; i < names.length; i++) cell = cell * sides[i] + Number(row[names.length + i]);
      data[cell] = Number(row[names.length * 2]);
    }
  }
  if (at) yield pack(at, data);
}

/** Mean compressed size of the chunks that hold a few rows, chosen by a hash of the position. */
async function meanBytes(from: Rows, value: string, names: readonly string[], sides: readonly number[]) {
  const picked = (
    await from.db.runAndReadAll(
      `select ${keysOf(names, sides).join(", ")} from ${from.rows}
       order by hash(${names.join(", ")}), ${names.join(", ")} limit ${sampleRows}`,
    )
  ).getRows();
  const times = new Map<string, number>();
  for (const at of picked) times.set(at.join("/"), (times.get(at.join("/")) ?? 0) + 1);
  const keys = keysOf(names, sides);
  const where = picked.map((at) => `(${at.map((n, i) => `${keys[i]} = ${n}`).join(" and ")})`);
  let sum = 0;
  for await (const { at, bytes } of packed(from, value, names, sides, where.join(" or ")))
    sum += bytes.length * times.get(at.join("/"))!;
  return sum / picked.length;
}

async function writeGrid(
  { db, rows, limits }: SeparateOutput,
  { value, axes, chunks: declared }: Grid,
  out: string,
  used: number,
  /** Files that this array can use when the build chooses its chunks. */
  share: number,
) {
  const names = axes.map(quote);
  const [[count, missing, negative, cells, ...largest]] = (
    await db.runAndReadAll(
      `select count(*),
         count(*) filter (${[value, ...axes].map((name) => `${quote(name)} is null`).join(" or ")}),
         count(*) filter (${names.map((name) => `${name} < 0`).join(" or ")}),
         count(distinct (${names.join(", ")})),
         ${names.map((name) => `max(${name})`).join(", ")}
       from ${rows}`,
    )
  ).getRows();
  if (Number(missing)) throw Error(`NULL in ${[value, ...axes].join(", ")}. Filter those rows out.`);
  if (Number(negative)) throw Error(`${axes.join(", ")} must be 0 or more`);
  if (Number(cells) !== Number(count))
    throw Error(`${axes.join(", ")}: ${Number(count) - Number(cells)} rows share a position with another row`);
  const shape = largest.map((max) => (max === null ? 0 : Number(max) + 1));
  const inFiles = async (sides: readonly number[]) => {
    const [[files]] = (
      await db.runAndReadAll(`select count(distinct (${keysOf(names, sides).join(", ")})) from ${rows}`)
    ).getRows();
    return Number(files);
  };
  const chunks =
    declared ??
    (await chooseChunks(
      shape,
      limits.maxFile,
      (sides) => meanBytes({ db, rows }, value, names, sides),
      // The metadata file counts too.
      async (sides) =>
        chunksOf(shape, sides).reduce((a, b) => a * b, 1) <= maxChunks && (await inFiles(sides)) + 1 <= share,
    ));
  const size = chunks.reduce((a, b) => a * b, 1);
  const counts = chunksOf(shape, chunks);
  const total = counts.reduce((a, b) => a * b, 1);
  if (total > maxChunks)
    throw Error(`${value}: the axes have ${total} chunks, more than ${maxChunks}. Use larger chunks`);
  const files = await inFiles(chunks);
  // The metadata file counts too.
  if (used + files + 1 > limits.maxFiles)
    throw Error(
      `${value}: ${files} chunks do not fit in the ${limits.maxFiles} files of the host. Use larger chunks`,
    );
  const written = new Set<number>();
  for await (const { at, bytes } of packed({ db, rows }, value, names, chunks)) {
    const file = join(out, "c", at.join("/"));
    await mkdir(dirname(file), { recursive: true });
    if (bytes.length > limits.maxFile)
      throw Error(`${value}: a chunk is larger than one file of the host. Use smaller chunks`);
    await writeFile(file, bytes);
    written.add(chunkNumber(at, counts));
  }
  await writeFile(
    join(out, "zarr.json"),
    JSON.stringify({
      zarr_format: 3,
      node_type: "array",
      shape,
      data_type: "float32",
      chunk_grid: { name: "regular", configuration: { chunk_shape: chunks } },
      chunk_key_encoding: { name: "default", configuration: { separator: "/" } },
      fill_value: "NaN",
      codecs: [
        { name: "bytes", configuration: { endian: "little" } },
        { name: "zstd", configuration: { level: 3, checksum: false } },
      ],
      dimension_names: axes,
      attributes: {},
    }),
  );
  return {
    shape,
    files: files + 1,
    ...(declared ? {} : { chunks: [...chunks] }),
    ...(written.size < total ? { empty: encodeEmpty(total, written) } : {}),
  };
}

/** Writes a Zarr v3 array for each search. Chunks without rows have no file. */
export async function writeArray(
  context: SeparateOutput,
  searches: Record<string, Grid>,
): Promise<Layout> {
  const layout: Layout = {};
  let used = 0;
  // Arrays with a size from the config first. The others share the files that are left.
  const order = Object.entries(searches).sort(([, a], [, b]) => Number(!a.chunks) - Number(!b.chunks));
  for (const [i, [id, grid]] of order.entries()) {
    const out = join(context.out, id);
    await mkdir(out);
    const { files, ...found } = await writeGrid(
      context,
      grid,
      out,
      used,
      Math.floor((context.limits.maxFiles - used) / (order.length - i)),
    );
    used += files;
    layout[id] = found;
  }
  return layout;
}
