// The chunk size for grid() without `chunks`. A read of one cell wastes little time when the file is
// smaller than tripBytes. A read of many files wastes little when filesAtOnce of them hold more than
// that. The size is the middle of the two. benchmarks/zarr has the reasons and the measurements.
import { filesAtOnce, tripBytes } from "../../../core/trip.js";

/** Compressed bytes that a chunk should have. */
export const chunkBytes = tripBytes / Math.sqrt(filesAtOnce);
/** Cells of a chunk are at most 2 ** mostCells, so that a client does not unpack more than 4 MiB for one cell. */
const mostCells = 20;
const firstCells = 14;

/**
 * Cells on each axis of a chunk with 2 ** exponent cells, as equal as powers of two allow, and later
 * axes first. An axis shorter than its side gets one chunk, and the others grow instead.
 */
export function sidesOf(shape: readonly number[], exponent: number) {
  const sides = shape.map(() => 1);
  for (let i = 0; i < exponent; i++) {
    const open = sides.filter((side, axis) => side < shape[axis]);
    if (!open.length) break;
    const least = Math.min(...open);
    sides[sides.findLastIndex((side, axis) => side === least && side < shape[axis])] *= 2;
  }
  return sides.map((side, axis) => Math.max(1, Math.min(side, shape[axis])));
}

/**
 * Chunk sides for an array. `measure` gives the mean compressed bytes of the chunks around some rows,
 * and `fits` whether the host has room for the files. Chunks grow until they fit, up to maxFile.
 */
export async function chooseChunks(
  shape: readonly number[],
  maxFile: number,
  measure: (sides: number[]) => Promise<number>,
  fits: (sides: number[]) => Promise<boolean>,
) {
  const whole = shape.reduce((sum, cells) => sum + Math.ceil(Math.log2(Math.max(1, cells))), 0);
  // Compression can add a little to a chunk that it does not shrink.
  const largest = Math.min(whole, Math.max(0, Math.floor(Math.log2(maxFile / 4.1))));
  const most = Math.min(mostCells, largest);
  let exponent = Math.min(firstCells, most);
  for (const seen = new Set<number>(); !seen.has(exponent) && exponent < most; ) {
    seen.add(exponent);
    const bytes = await measure(sidesOf(shape, exponent));
    const step = Math.round(Math.log2(chunkBytes / bytes));
    exponent = Math.max(0, Math.min(most, exponent + step));
  }
  while (exponent < largest && !(await fits(sidesOf(shape, exponent)))) exponent++;
  return sidesOf(shape, exponent);
}
