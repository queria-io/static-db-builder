import type { LogicalColumn } from "./logical.js";

export type SdbErrorCode =
  /** A search was called with a wrong value, or createClient without something it needs. */
  | "SDB_INVALID_ARGUMENT"
  /** A file of the index is not there. */
  | "SDB_MISSING_FILE"
  /** The app and the index were built with different settings or versions of SDB. */
  | "SDB_INCOMPATIBLE_INDEX"
  /** A file could not be read: no connection, an error of the server, or other content. */
  | "SDB_READ_FAILED";

/** An error of the client. The code stays the same between releases. The message can change. */
export class SdbError extends Error {
  readonly code: SdbErrorCode;
  constructor(code: SdbErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SdbError";
    this.code = code;
  }
}

export const invalid = (message: string, options?: ErrorOptions) =>
  new SdbError("SDB_INVALID_ARGUMENT", message, options);

/** A request that failed without an answer. fetch throws a TypeError without a code. */
export function unread(error: unknown, path?: string) {
  if (error instanceof SdbError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new SdbError("SDB_READ_FAILED", path ? `Cannot read ${path}: ${message}` : message, {
    cause: error,
  });
}

export function valid(kind: LogicalColumn["kind"], value: unknown) {
  if (kind === "text") return typeof value === "string";
  if (kind === "bytes" || kind === "struct") return false;
  if (kind === "integer" || kind === "real") return Number.isFinite(value);
  if (kind === "date" || kind === "timestamp")
    return value instanceof Date && Number.isFinite(value.getTime());
  return typeof value === kind;
}

const inputs = { text: "a string", integer: "an integer", bigint: "a bigint" } as const;
export type KeyKind = keyof typeof inputs;
/** A value to look up. Another type would match nothing, which looks like a missing row. */
export function checkKey(column: string, kind: KeyKind, value: unknown) {
  if (!valid(kind, value) || (kind === "integer" && !Number.isSafeInteger(value)))
    throw invalid(`${column} expects ${inputs[kind]}`);
  if (typeof value === "bigint" && BigInt.asIntN(64, value) !== value)
    throw invalid(`${column} expects a bigint that fits in 64 bits`);
}

const isObject = (value: unknown): value is object =>
  !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date);
/** Object.entries() of false or "" is empty, so a wrong value would look like no condition. */
export function checkObject(name: string, value: unknown) {
  if (!isObject(value)) throw invalid(name + " must be an object");
}

/**
 * A search without options that rejects an object after its arguments. Anything else there is
 * ignored, because values.map(search) passes an index.
 */
export const withoutOptions = <A extends unknown[], R>(search: (...args: A) => Promise<R>, count = 1) =>
  (async (...args: A) => {
    const extra: unknown = args[count];
    if (isObject(extra)) checkOptions(extra, []);
    return search(...args);
  }) as (...args: A) => Promise<R>;

/** Options of a search. A misspelled one would be ignored without notice. */
export function checkOptions(options: unknown, names: readonly string[]) {
  if (options === undefined) return;
  checkObject("The options of a search", options);
  for (const name of Object.keys(options as object))
    if (!names.includes(name))
      throw invalid(
        `unknown search option ${name}. ${names.length ? "Use one of: " + names.join(", ") : "This search takes none"}`,
      );
}

export type Limit = {
  /** The most rows to return. Default: every row. The search reads the same files. */
  limit?: number;
};
/** The number of rows to return. */
export function countRows(value: number | undefined, name = "limit", fallback = Infinity) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 0) throw invalid(name + " must be 0 or more");
  return value;
}

/** A file of the index, with the length that the index recorded for it. */
export function checkFile(
  path: string,
  data: ArrayBuffer | null | undefined,
  bytes = data?.byteLength,
): asserts data is ArrayBuffer {
  if (!data)
    throw new SdbError(
      "SDB_MISSING_FILE",
      `Missing index file ${path}. The index is not complete, or the app uses a version that was deleted.`,
    );
  if (data.byteLength !== bytes) throw new SdbError("SDB_READ_FAILED", "short read of " + path);
}

/**
 * Parses a file of the index. Some servers answer with a page for a file that is not there, and the
 * error of a parser would not say so.
 */
export async function parseFile<T>(path: string, parse: () => T | Promise<T>): Promise<T> {
  try {
    return await parse();
  } catch (error) {
    if (error instanceof SdbError) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new SdbError(
      "SDB_READ_FAILED",
      `The content of ${path} is not a file of the index: ${reason}. The server must answer with 404 when a file is not there, not with a page.`,
    );
  }
}
