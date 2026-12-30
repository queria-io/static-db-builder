/** Reads part of a file. */
export type RangeRead = (path: string, offset: number, length: number) => Promise<ArrayBuffer>;
/** Reads the rows of a file. */
export type Read = (<T>(path: string, signal?: AbortSignal) => Promise<T[]>) & { range?: RangeRead; uncached?: boolean };

/** Bind a signal to the full-file reads of a single search. */
export function withSignal(read: Read, signal?: AbortSignal): Read {
  if (!signal) return read;
  signal.throwIfAborted();
  return <T>(path: string) => read<T>(path, signal);
}
