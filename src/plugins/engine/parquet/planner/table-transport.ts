import { decompress } from "fzstd";
import { parquetMetadata, parquetReadObjects } from "hyparquet";
import { tableOfFile, type Destination } from "../../../../core/host.js";
import { directoryPath } from "./directory.js";
import type { Layout, RangeRead, Read } from "./reader.js";
import { validateColumns } from "./schema.js";
import { decodeRows } from "./values.js";

const compressors = { ZSTD: (data: Uint8Array) => decompress(data) };

const tableOf = (destination: Destination, path: string) =>
  tableOfFile(path.slice(destination.path.length + 1));

type Files = (path: string) => Promise<ArrayBuffer | null>;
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
    if (!item.data || item.data.byteLength !== layout.directories[item.name].pages?.[0]?.bytes)
      throw Error("missing or short directory " + item.path);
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
  const cache = new Map<string, Promise<unknown[]>>();
  const load = async <T>(path: string) => {
    const file = await io.files(path);
    if (!file)
      throw Error(
        `Missing index file ${path}. The index is not complete, or the app uses a version that was deleted.`,
      );
    const name = tableOf(destination, path);
    return decodeRows(await decodeFile<T>(layout, name, file), layout.logical?.[name], name);
  };
  // Searches running together often need the same file. Share the read, not the memory.
  const active = new Map<string, Promise<unknown[]>>();
  const stream: Read = <T>(path: string) => {
    let pending = active.get(path);
    if (!pending) {
      pending = load(path).finally(() => active.delete(path));
      active.set(path, pending);
    }
    return pending as Promise<T[]>;
  };
  stream.uncached = true;
  const read: Read = <T>(path: string) => {
    let pending = cache.get(path);
    if (!pending) {
      pending = stream(path);
      cache.set(path, pending);
      pending.catch(() => cache.delete(path));
    }
    return pending as Promise<T[]>;
  };
  return { layout, read, stream, range: io.range, directoryFiles };
}
