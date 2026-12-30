import { checkFile, parseFile } from "../../../../core/errors.js";
import { decompress } from "../../../../core/zstd.js";
import { parquetMetadata, parquetReadObjects } from "hyparquet";
import { tableOfFile, type Destination } from "../../../../core/host.js";
import { directoryPath } from "./directory.js";
import type { Layout, RangeRead, Read } from "./reader.js";
import { validateColumns } from "./schema.js";
import { decodeRows } from "./values.js";

const compressors = { ZSTD: (data: Uint8Array) => decompress(data) };

const tableOf = (destination: Destination, path: string) =>
  tableOfFile(path.slice(destination.path.length + 1));

type Files = (path: string, signal?: AbortSignal) => Promise<ArrayBuffer | null>;
export type TableFiles = { layout: Promise<Layout>; files: Files; range?: RangeRead };

/** Rows as stored, before the logical types are applied. */
async function decodeFile<T>(layout: Layout, name: string, file: ArrayBuffer) {
  const metadata = parquetMetadata(file);
  validateColumns(metadata.schema, layout.columns?.[name], name);
  return (await parquetReadObjects({ file, metadata, compressors, utf8: false })) as T[];
}

/** Reads the first directory page of each named table along with the layout. */
export async function preloadDirectory(destination: Destination, io: TableFiles, sorted: string[] = []) {
  const prefetched = new Map<string, ArrayBuffer>();
  const [layout, initial] = await Promise.all([
    io.layout,
    Promise.all(
      sorted.map(async (name) => {
        const path = directoryPath(destination, name, 0);
        try {
          return { name, path, data: await io.files(path) };
        } catch (error) {
          return { name, path, error };
        }
      }),
    ),
  ]);
  for (const item of initial) {
    if (!layout.directories?.[item.name]) continue;
    if ("error" in item) throw item.error;
    checkFile(item.path, item.data, layout.directories[item.name].pages?.[0]?.bytes);
    prefetched.set(item.path, item.data);
  }
  const directoryFiles = async (path: string) => {
    const data = prefetched.get(path);
    if (!data) return io.files(path);
    prefetched.delete(path);
    return data;
  };
  return { layout, directoryFiles };
}

export async function connect(
  destination: Destination,
  io: TableFiles,
  sorted?: typeof preloadDirectory,
  names?: string[],
) {
  const { layout, directoryFiles } = sorted
    ? await sorted(destination, io, names)
    : { layout: await io.layout, directoryFiles: undefined };
  for (const name of Object.keys(layout.tables))
    if (!Array.isArray(layout.columns?.[name])) throw Error("missing columns " + name);
  const cache = new Map<string, unknown[]>();
  const load = async <T>(path: string, signal?: AbortSignal) => {
    const file = await io.files(path, signal);
    signal?.throwIfAborted();
    checkFile(path, file);
    const name = tableOf(destination, path);
    const rows = await parseFile(path, () => decodeFile<T>(layout, name, file));
    return decodeRows(rows, layout.logical?.[name], name);
  };
  // One fetch can serve several searches. Abort it only when the last caller leaves.
  type Pending = { data: Promise<unknown[]>; controller?: AbortController; users: number };
  const active = new Map<string, Pending>();
  const stream: Read = <T>(path: string, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    let pending = active.get(path);
    if (!pending) {
      const controller = signal ? new AbortController() : undefined;
      const data = load(path, controller?.signal).finally(() => {
        if (active.get(path)?.data === data) active.delete(path);
      });
      pending = { data, controller, users: 0 };
      active.set(path, pending);
    }
    const request = pending;
    request.users++;
    const data = request.data as Promise<T[]>;
    if (!signal) return data;
    return new Promise<T[]>((resolve, reject) => {
      const abort = () => {
        if (--request.users === 0 && active.get(path) === request) {
          active.delete(path);
          request.controller?.abort(signal.reason);
        }
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      data.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
      if (signal.aborted) abort();
    });
  };
  stream.uncached = true;
  const read: Read = async <T>(path: string, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const cached = cache.get(path);
    if (cached) return cached as T[];
    const rows = await stream<T>(path, signal);
    cache.set(path, rows);
    return rows;
  };
  return { layout, read, stream, range: io.range, directoryFiles };
}
