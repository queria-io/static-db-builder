/** Chunks on each axis. */
export const chunksOf = (shape: readonly number[], chunks: readonly number[]) =>
  shape.map((cells, i) => Math.ceil(cells / chunks[i]));
/** The number of a chunk, with the last axis changing fastest. */
export const chunkNumber = (chunk: readonly number[], counts: readonly number[]) =>
  chunk.reduce((n, at, i) => n * counts[i] + at, 0);
