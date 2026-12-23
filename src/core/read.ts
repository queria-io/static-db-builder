/** Reads part of a file. */
export type RangeRead = (path: string, offset: number, length: number) => Promise<ArrayBuffer>;
/** Reads the rows of a file. */
export type Read = (<T>(path: string) => Promise<T[]>) & { range?: RangeRead; uncached?: boolean };
