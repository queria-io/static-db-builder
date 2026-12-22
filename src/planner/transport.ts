import { decodeRows } from "./values.js";
import { directoryPath } from "./directory.js";

import { validateColumns } from "./schema.js";
import { decompress, parquetReadObjects, parquetMetadata, supportsParquet } from "#sdb-parquet";
import type { Layout, Read, RangeRead } from "./reader.js";
import {
  currentKey,
  revisionRoot,
  prefix,
  targetPlugin,
  type Target,
  type TargetPlugin,
} from "../target.js";
const compressors = { ZSTD: (data: Uint8Array) => decompress(data) };
export type Manifest = Layout & { revision?: string };
type Files = (path: string) => Promise<ArrayBuffer | null>;
export type Transport =
  | {
      manifest?: Manifest;
      files: Files;
      baseURL?: string;
      onRead?: (path: string, bytes: number) => void;
      range?: RangeRead;
    }
  | { manifest: Manifest; assets?: Files; read: Read; stream?: Read; range?: RangeRead };

export const tableOf = (destination: Target, path: string) =>
  path.slice(destination.path.length + 1).split(/[/.]/)[0];

/** Rows as stored, before the logical types are applied. */
export async function decodeFile<T>(manifest: Manifest, name: string, file: ArrayBuffer) {
  if (manifest.format === "json") {
    const data = JSON.parse(new TextDecoder().decode(file));
    if (!Array.isArray(data)) throw Error("invalid JSON rows " + name);
    return data as T[];
  }
  const metadata = parquetMetadata(file);
  validateColumns(metadata.schema, manifest.columns?.[name], name);
  return (await parquetReadObjects({ file, metadata, compressors })) as T[];
}

export async function loadManifest(destination: Target, files: Files): Promise<Manifest> {
  const data = await files(prefix(destination) + "/" + destination.manifest);
  if (!data) throw Error("missing index version");
  return JSON.parse(new TextDecoder().decode(data));
}

export type ClientTarget =
  | Target
  | (Omit<Target, "pin"> & {
      host: "r2" | (TargetPlugin & { delivery: "versioned" });
      pin: { current: true };
    });

// Resolve current once. All subsequent reads, including Range, use the immutable build.
export async function resolveClient(target: ClientTarget, io: Transport) {
  if ("current" in target.pin) {
    if (targetPlugin(target.host).delivery !== "versioned" || !("files" in io) || io.manifest)
      throw Error("current requires versioned files without a pinned manifest");
    const data = await io.files(currentKey);
    if (!data) throw Error("missing current.json");
    io.onRead?.(currentKey, data.byteLength);
    const { version, revision, prefixPreload } = JSON.parse(new TextDecoder().decode(data));
    if (typeof version !== "string" || !version) throw Error("invalid current.json");
    const base = revisionRoot(revision);
    const range = io.range;
    const pinned: Transport = {
      files: (path) => io.files(base + path),
      baseURL: io.baseURL && new URL(base, io.baseURL).href,
      range: range && ((path, offset, length) => range(base + path, offset, length)),
      onRead: io.onRead,
    };
    const hints = new Set<string>(Array.isArray(prefixPreload) ? prefixPreload : []);
    return {
      destination: { ...target, pin: { version: version as string } },
      io: pinned,
      revision,
      hints,
    };
  }
  const destination: Target = { ...target, pin: target.pin };
  if (targetPlugin(target.host).delivery === "bundled" && !io.manifest && "files" in io) {
    const manifest = await loadManifest(destination, io.files);
    return { destination, io: { ...io, manifest } };
  }
  return { destination, io };
}

export async function preloadDirectory(destination: Target, io: Transport, sorted: string[] = []) {
  const prefetched = new Map<string, ArrayBuffer>();
  const fetchDirectory =
    "files" in io
      ? async (path: string) => {
          const data = await io.files(path);
          if (data) io.onRead?.(path, data.byteLength);
          return data;
        }
      : undefined;
  const [manifest, initial] = await Promise.all([
    io.manifest ?? ("files" in io ? loadManifest(destination, io.files) : undefined),
    Promise.all(
      sorted.map(async (name) => {
        if (!fetchDirectory || (io.manifest && !io.manifest.directories?.[name])) return;
        const path = directoryPath(destination, name, 0);
        try {
          return { name, path, data: await fetchDirectory(path) };
        } catch (error) {
          return { name, path, error };
        }
      }),
    ),
  ]);
  if (!manifest) throw Error("missing index version");
  for (const item of initial) {
    if (!item || !manifest.directories?.[item.name]) continue;
    if ("error" in item) throw item.error;
    if (!item.data || item.data.byteLength !== manifest.directories[item.name].pages?.[0]?.bytes)
      throw Error("missing or short directory " + item.path);
    prefetched.set(item.path, item.data);
  }
  const directoryFiles = fetchDirectory
    ? async (path: string) => {
        const data = prefetched.get(path);
        if (!data) return fetchDirectory(path);
        prefetched.delete(path);
        return data;
      }
    : undefined;
  return { manifest, directoryFiles };
}
export async function connect(
  destination: Target,
  io: Transport,
  sorted?: typeof preloadDirectory,
  names?: string[],
) {
  const { manifest, directoryFiles } = sorted
    ? await sorted(destination, io, names)
    : {
        manifest:
          "files" in io
            ? (io.manifest ?? (await loadManifest(destination, io.files)))
            : io.manifest,
        directoryFiles: undefined,
      };
  if (manifest.revision || manifest.columns) {
    for (const name of Object.keys(manifest.tables))
      if (!Array.isArray(manifest.columns?.[name])) throw Error("missing columns " + name);
  }
  if (!supportsParquet && manifest.format !== "json")
    throw Error("This reader supports JSON only. Remove the sdb-json condition to read Parquet.");
  let read: Read, stream: Read;
  if ("read" in io) {
    const typed = (fn: Read): Read => {
      if (!manifest.logical) return fn;
      const wrap: Read = async <T>(path: string) => {
        const name = tableOf(destination, path);
        return decodeRows(await fn<T>(path), manifest.logical?.[name], name);
      };
      wrap.range = fn.range;
      wrap.uncached = fn.uncached;
      return wrap;
    };
    read = typed(io.read);
    stream = io.stream ? typed(io.stream) : read;
  } else {
    const cache = new Map<string, Promise<unknown[]>>();
    const load = async <T>(path: string) => {
      const file = await io.files(path);
      if (!file) return [];
      io.onRead?.(path, file.byteLength);

      const name = tableOf(destination, path);
      return decodeRows(await decodeFile<T>(manifest, name, file), manifest.logical?.[name], name);
    };
    // Searches running together often need the same file. Share the read, not the memory.
    const active = new Map<string, Promise<unknown[]>>();
    stream = <T>(path: string) => {
      let pending = active.get(path);
      if (!pending) {
        pending = load(path).finally(() => active.delete(path));
        active.set(path, pending);
      }
      return pending as Promise<T[]>;
    };
    stream.uncached = true;
    read = <T>(path: string) => {
      let pending = cache.get(path);
      if (!pending) {
        pending = stream(path);
        cache.set(path, pending);
        pending.catch(() => cache.delete(path));
      }
      return pending as Promise<T[]>;
    };
  }
  const range =
    io.range && "files" in io && io.onRead
      ? async (path: string, offset: number, length: number) => {
          const bytes = await io.range!(path, offset, length);
          io.onRead!(path, bytes.byteLength);
          return bytes;
        }
      : io.range;
  return { manifest, read, stream, range, directoryFiles };
}
