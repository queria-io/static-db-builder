import { invalid, SdbError } from "./errors.js";
import { filesRoot, type HostPlugin } from "./host.js";
import {
  byEngine,
  entriesOf,
  destinationOf,
  type Engine,
  type Entry,
  type OpenContext,
  type SearchIndex,
  type SearchQuery,
} from "./engine.js";
import {
  assertManifest,
  loadManifest,
  resolveClient,
  type ClientDestination,
  type Transport,
} from "./transport.js";
export { loadManifest, type Manifest, type Transport } from "./transport.js";

type Bindable = { bind(...args: never[]): unknown };
type Runnable = { client(...args: never[]): unknown };
type ClientOf<T> = T extends readonly [infer Head, ...infer Rest]
  ? ClientOf<Head> & (Rest extends readonly [] ? unknown : ClientOf<Rest>)
  : T extends Bindable
    ? ReturnType<T["bind"]>
    : never;
export type Client<I, C> = { [K in keyof I]: ClientOf<I[K]> } & {
  [K in keyof C]: C[K] extends Runnable ? ReturnType<C[K]["client"]> : never;
};
export type ClientConfig<I, C> = { indexes: I; queries?: C; destination: ClientDestination };

export async function createClient<
  const I extends Record<string, Entry>,
  C extends Record<string, SearchQuery> = {},
>(config: ClientConfig<I, C>, io: Transport): Promise<Client<I, C>> {
  return (await bindClient(config, io)) as Client<I, C>;
}

function merge(name: string, parts: unknown[]) {
  if (parts.length === 1) return parts[0];
  const merged: Record<string, unknown> = Object.create(null);
  for (const part of parts) {
    if (!part || typeof part !== "object")
      throw Error(`Searches of ${name} cannot be combined. Each needs a name.`);
    for (const [id, search] of Object.entries(part)) {
      if (Object.hasOwn(merged, id)) throw Error(`duplicate search ${name}.${id}`);
      merged[id] = search;
    }
  }
  return merged;
}

/** Reads each key once. memory holds the values of one version, so older ones are dropped. */
function keep(memory: Map<string, unknown> | undefined, revision: string) {
  const pending = new Map<string, Promise<unknown>>();
  return <T>(key: string, load: () => Promise<T>): Promise<T> => {
    const id = revision + ":" + key;
    if (memory?.has(id)) return Promise.resolve(memory.get(id) as T);
    const started = pending.get(id);
    if (started) return started as Promise<T>;
    const reading = load().then(
      (value) => {
        for (const old of memory?.keys() ?? [])
          if (!old.startsWith(revision + ":")) memory!.delete(old);
        memory?.set(id, value);
        return value;
      },
      (error) => {
        pending.delete(id);
        throw error;
      },
    );
    pending.set(id, reading);
    return reading;
  };
}

/** Opens every engine once. fallback also opens declarations that name no engine. */
export async function bindClient(
  config: ClientConfig<Record<string, object>, Record<string, object>>,
  io: Transport,
  fallback?: Engine,
): Promise<Record<string, unknown>> {
  const groups = byEngine(config.indexes, config.queries, fallback);
  if (fallback && !groups.has(fallback.name))
    groups.set(fallback.name, { engine: fallback, indexes: {}, queries: {} });
  if (!groups.size) throw Error("missing indexes");
  const {
    destination,
    io: pinned,
    revision,
    preload,
  } = await resolveClient(config.destination, io);
  const ready = !!pinned.manifest;
  // The manifest of an index that ships with the app is always read first.
  const root = filesRoot(destination, pinned.manifest?.revision);
  const manifest = Promise.resolve(pinned.manifest ?? loadManifest(destination, pinned.files)).then(
    (found) => {
      assertManifest(destination, found, revision);
      return found;
    },
  );
  const { onRead, range, baseURL } = pinned;
  // Without a revision, values of another build could not be told apart.
  const build = revision || pinned.manifest?.revision;
  const memory = build ? pinned.memory : undefined;
  const remember = keep(memory, build ?? "");

  const contextOf = (engine: Engine): OpenContext => {
    const own = destinationOf(destination, engine.name);
    const locate = (path: string) => {
      if (!isPath(path)) throw Error("invalid engine path " + path);
      return root + "/" + engine.name + "/" + path;
    };
    const metadata = manifest.then(({ engines }) => {
      const found = Object.hasOwn(engines, engine.name) ? engines[engine.name] : undefined;
      if (!found) throw new SdbError("SDB_INCOMPATIBLE_INDEX", `The index has no files for ${engine.name}. Run sdb build again.`);
      if (found.format !== engine.format)
        throw new SdbError("SDB_INCOMPATIBLE_INDEX", 
          `${engine.name} files use format ${found.format}, but this client reads ${engine.format}. Build and deploy both together.`,
        );
      return found.metadata;
    });
    // An engine may fail before it looks at the metadata.
    metadata.catch(() => {});
    return {
      destination: own,
      metadata,
      ready,
      preload: preload && new Set(preload[engine.name] ?? []),
      async files(path) {
        const full = locate(path);
        const data = await pinned.files(full);
        if (data) onRead?.(full, data.byteLength);
        return data;
      },
      range:
        range &&
        (async (path, offset, length) => {
          const full = locate(path);
          const data = await range(full, offset, length);
          onRead?.(full, data.byteLength);
          return data;
        }),
      baseURL: baseURL && new URL(root + "/" + engine.name + "/", baseURL).href,
      remember: (key, load) => remember(own.path + "/" + key, load),
      shared: !!memory,
    };
  };

  const opened = new Map(
    await Promise.all(
      [...groups].map(
        async ([name, { engine, indexes, queries }]) =>
          [name, await engine.open(indexes, contextOf(engine), queries)] as const,
      ),
    ),
  );
  const result: Record<string, unknown> = Object.create(null);
  const add = (name: string, member: unknown) => {
    if (Object.hasOwn(result, name) || name === "then")
      throw Error("duplicate or reserved client member " + name);
    result[name] = member;
  };
  const parts = new Map<string, unknown[]>();
  for (const [name, index] of entriesOf(config.indexes)) {
    const engine = (index as Partial<SearchIndex>).engine ?? fallback!;
    parts.set(name, [...(parts.get(name) ?? []), opened.get(engine.name)!.indexes[name]]);
  }
  for (const [name, members] of parts) add(name, merge(name, members));
  for (const { queries = {} } of opened.values())
    for (const [name, member] of Object.entries(queries)) add(name, member);
  return result;
}

const isPath = (path: string) =>
  path.split("/").every((part) => /^[\w.-]+$/.test(part) && part !== "." && part !== "..");

/** Read index files over HTTP. Pass a binding's fetch to read Workers static assets. */
export function httpFiles(
  base: string | URL = "/",
  fetcher: (url: string) => Promise<Response> = (url) => fetch(url),
) {
  const root = String(base).replace(/\/?$/, "/");
  return async (path: string) => {
    const response = await fetcher(root + path);
    if (response.status === 404) return null;
    if (!response.ok) throw new SdbError("SDB_READ_FAILED", response.status + " " + path);
    return response.arrayBuffer();
  };
}

/**
 * Reads index files from the host in sdb.config.ts, such as s3(), with the permissions of the code.
 * For apps on a server, because a browser must not hold credentials.
 */
export function hostFiles(host: HostPlugin): Required<Pick<Transport, "files" | "range">> {
  const storage = host.storage?.("search");
  if (!storage)
    throw Error("hostFiles() needs a host that sdb deploy uploads to, such as s3() from static-db-builder/host/s3");
  const read = async (path: string, range?: { offset: number; length: number }) => {
    // Keeps a value from outside the app from reading other files with its permissions.
    if (!isPath(path)) throw invalid("invalid path " + JSON.stringify(path));
    try {
      return (await storage.read(path, range))?.data ?? null;
    } catch (error) {
      throw new SdbError("SDB_READ_FAILED", (error as Error).message);
    }
  };
  return {
    files: (path) => read(path),
    range: async (path, offset, length) => {
      const data = await read(path, { offset, length });
      if (!data) throw new SdbError("SDB_MISSING_FILE", "404 " + path);
      return data;
    },
  };
}

/** Reads parts of files over HTTP. Goes in range, for files that a bucket or a CDN serves. */
export function httpRange(
  base: string | URL = "/",
  fetcher: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
) {
  const root = String(base).replace(/\/?$/, "/");
  return async (path: string, offset: number, length: number) => {
    const headers = { Range: `bytes=${offset}-${offset + length - 1}` };
    const response = await fetcher(root + path, { headers });
    if (!response.ok)
      throw new SdbError(
        response.status === 404 ? "SDB_MISSING_FILE" : "SDB_READ_FAILED",
        response.status + " " + path,
      );
    const body = await response.arrayBuffer();
    // Some caches ignore Range and send the whole file with 200.
    const data = response.status === 206 ? body : body.slice(offset, offset + length);
    if (data.byteLength !== length) throw new SdbError("SDB_READ_FAILED", "short range of " + path);
    return data;
  };
}
