import { SdbError, invalid, parseFile } from "../../../core/errors.js";
import { decompress } from "../../../core/zstd.js";
import { decodeEmpty } from "../../../core/empty.js";
import { separate, type SeparateFiles, type SeparateOutput } from "../../../core/engine.js";
import { schemaKey, type LogicalSchema, type Table } from "../../../core/logical.js";
import { chunkNumber, chunksOf } from "./chunks.js";
import { writeArray } from "#sdb-zarr-build";

const engine = separate("zarr", 2);

/** The column with the values, the columns with the position on each axis, and the chunk size when the config sets it. */
export type Grid = {
  value: string;
  axes: readonly string[];
  chunks?: readonly number[];
  /** Cells that one read may return. */
  maxCells: number;
};
/** Cells on each axis, the chunk size that the build chose, and the chunks without rows, which have no file. */
export type Layout = Record<string, { shape: number[]; chunks?: number[]; empty?: string }>;
export type Window = {
  /** Cells on each axis of the part that was read. */
  shape: number[];
  /** The values, with the last axis changing fastest. Cells without a row are NaN. */
  data: Float32Array;
};
/** Reads the cells from start up to, not including, end on each axis. */
export type Read = (...ranges: readonly (readonly [start: number, end: number])[]) => Promise<Window>;

/** Positions of every combination of the ranges, the last one changing fastest. */
function* product(ranges: readonly (readonly [number, number])[]): Generator<number[]> {
  const at = ranges.map(([start]) => start);
  if (ranges.some(([start, end]) => start >= end)) return;
  for (;;) {
    yield [...at];
    let axis = ranges.length - 1;
    while (axis >= 0 && ++at[axis] === ranges[axis][1]) at[axis] = ranges[axis--][0];
    if (axis < 0) return;
  }
}

function open(
  { axes, chunks: declared, maxCells }: Grid,
  id: string,
  { files, layout }: SeparateFiles,
): Read {
  const { shape, empty, chunks = declared } = ((layout ?? {}) as Layout)[id] ?? {};
  if (!Array.isArray(shape) || shape.length !== axes.length || chunks?.length !== axes.length)
    throw Error("Missing zarr layout " + id);
  const cells = chunks.reduce((a, b) => a * b, 1);
  const counts = chunksOf(shape, chunks);
  const isEmpty =
    empty === undefined ? () => false : decodeEmpty(empty, counts.reduce((a, b) => a * b, 1));
  return async (...ranges) => {
    if (ranges.length !== axes.length)
      throw invalid(`Pass ${axes.length} ranges, for ${axes.join(" and ")}`);
    for (const [i, range] of ranges.entries()) {
      const [start, end] = Array.isArray(range) ? range : [NaN, NaN];
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start)
        throw invalid(`${axes[i]} expects a range of whole numbers from 0, such as [0, 10]`);
    }
    // Cells past the end of an axis have no rows, like other cells without one.
    const out = ranges.map(([start, end]) => end - start);
    const total = out.reduce((a, b) => a * b, 1);
    if (total > maxCells)
      throw invalid(
        `The ranges hold ${total} cells, more than ${maxCells}. Read a smaller part, or raise maxCells`,
      );
    const data = new Float32Array(total).fill(NaN);
    // An empty range on one axis would still read the chunks along the others.
    if (!total) return { shape: out, data };
    const wanted = ranges.map(
      ([start, end], i) =>
        [Math.floor(start / chunks[i]), Math.ceil(Math.min(end, shape[i]) / chunks[i])] as const,
    );
    const read = async (chunk: number[]) => {
      if (isEmpty(chunkNumber(chunk, counts))) return;
      const file = await files(`${id}/c/${chunk.join("/")}`);
      if (!file)
        throw new SdbError("SDB_MISSING_FILE", 
          `Missing zarr chunk ${id}/c/${chunk.join("/")}. The index is not complete, or the app uses a version that was deleted.`,
        );
      const bytes = await parseFile(`${id}/c/${chunk.join("/")}`, () => decompress(new Uint8Array(file)));
      if (bytes.length !== cells * 4) throw new SdbError("SDB_READ_FAILED", `Short zarr chunk ${id}/c/${chunk.join("/")}`);
      const values = new Float32Array(bytes.buffer, bytes.byteOffset, cells);
      // The part of the chunk inside the ranges, as positions in the array.
      const part = chunk.map(
        (n, i) =>
          [Math.max(ranges[i][0], n * chunks[i]), Math.min(ranges[i][1], (n + 1) * chunks[i])] as const,
      );
      for (const at of product(part)) {
        let from = 0;
        let to = 0;
        for (const [i, position] of at.entries()) {
          from = from * chunks[i] + (position - chunk[i] * chunks[i]);
          to = to * out[i] + (position - ranges[i][0]);
        }
        data[to] = values[from];
      }
    };
    // A few chunks at a time, so a wide read does not open every file at once.
    const pending = product(wanted);
    const worker = async () => {
      for (const chunk of pending) await read(chunk);
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    return { shape: out, data };
  };
}

/**
 * Arrays made from one table, read by ranges of positions. sdb build generates this from grid()
 * in the config. The files are a Zarr v3 array, which other Zarr readers open too.
 */
export function zarr<S extends LogicalSchema, const C extends Record<string, Grid>>(
  table: Table<S>,
  searches: C,
) {
  const logical = table[schemaKey];
  return {
    engine,
    logical,
    contract: searches as Record<string, Grid>,
    write: (context: SeparateOutput) => writeArray(context, searches),
    bind: (context: SeparateFiles) =>
      Object.fromEntries(
        Object.entries(searches).map(([id, grid]) => [id, open(grid, id, context)]),
      ) as { [K in keyof C]: Read },
  };
}
