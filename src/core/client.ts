import { checkObject, invalid, SdbError, unread } from "./errors.js";
import { builds, filesRoot, type HostPlugin, type Storage } from "./host.js";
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
  keptManifest,
  loadManifest as manifestAt,
  reported,
  resolveClient,
  type ClientDestination,
  type Manifest,
  type Placed,
  type Transport,
  versionKeys,
} from "./transport.js";
export type { Manifest } from "./transport.js";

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
>(config: ClientConfig<I, C>, options?: ClientOptions): Promise<Client<I, C>> {
  return (await bindClient(config, transportOf(config, options))) as Client<I, C>;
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

/** Reads each key once. memory holds the files of one version, so older ones are dropped. */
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
          if (!old.startsWith(revision + ":") && !old.startsWith(versionKeys)) memory!.delete(old);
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
  io: Placed,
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
  const manifest = Promise.resolve(pinned.manifest ?? manifestAt(destination, pinned.files, pinned.onRead)).then(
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
      async files(path, signal) {
        const full = locate(path);
        return reported(onRead, full, () => pinned.files(full, signal));
      },
      range:
        range &&
        (async (path, offset, length) => {
          const full = locate(path);
          return reported(onRead, full, () => range(full, offset, length), offset);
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

type FileReader = Required<Pick<Transport, "files" | "range">>;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
/** The part of a bucket bound to a Cloudflare Worker that the client calls. */
type Bucket = {
  get(
    key: string,
    options?: { range: { offset: number; length: number } },
  ): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
};
type Place =
  | {
      /**
       * URL of the folder that holds the index files. Default "/", the root of the site, when the
       * index ships with the app.
       */
      from?: string | URL;
      /** Called instead of the global fetch, such as to read the static assets of a Worker. */
      fetch?: Fetch;
      cache?: undefined;
    }
  | {
      /**
       * A bucket bound to a Cloudflare Worker, or a host as in sdb.config.ts, such as s3(), which
       * is read with the permissions of the code. Browsers must not hold credentials, so they pass
       * a URL.
       */
      from: Bucket | HostPlugin;
      fetch?: undefined;
      /**
       * Keeps the files of a version for a day, such as caches.default of Cloudflare Workers, so
       * that a new process does not read them from the storage again.
       */
      cache?: FileCache;
    };
type Own = Pick<Transport, "files" | "range">;
/** The part of the Cache API that the client calls. */
type FileCache = {
  match(url: string): Promise<Response | undefined>;
  put(url: string, response: Response): Promise<unknown>;
};
type Without<T> = { [K in keyof T]?: undefined };
/** What createClient takes: the place to read from, or functions of your own that read files. */
export type ClientOptions = Omit<Transport, keyof Own> &
  ((Place & Without<Own>) | (Own & { from?: undefined; fetch?: undefined; cache?: undefined }));

const optionNames: Record<keyof Transport | "from" | "fetch" | "cache", true> = {
  from: true,
  fetch: true,
  files: true,
  range: true,
  baseURL: true,
  onRead: true,
  memory: true,
  maxAge: true,
  cache: true,
  waitUntil: true,
  manifest: true,
};

/** A misspelled option would be ignored without notice. */
function checkClientOptions(options: ClientOptions) {
  checkObject("The options of a client", options);
  for (const name of Object.keys(options))
    if (!Object.hasOwn(optionNames, name))
      throw invalid(
        `unknown client option ${name}. Use one of: ${Object.keys(optionNames).join(", ")}`,
      );
  const { memory, maxAge = 0, cache, waitUntil } = options;
  // A Map of another realm, as in some test runners, is not an instance of this Map.
  if (memory !== undefined && Object.prototype.toString.call(memory) !== "[object Map]")
    throw invalid("memory must be a Map");
  if (!(maxAge >= 0)) throw invalid("maxAge must be a number of milliseconds, such as 60_000");
  if (cache !== undefined && (typeof cache?.match !== "function" || typeof cache.put !== "function"))
    throw invalid("cache must be a Cache, such as caches.default");
  if (waitUntil !== undefined && typeof waitUntil !== "function")
    throw invalid("waitUntil must be a function");
}

/** ctx.waitUntil of a Worker throws when it is passed without ctx. */
const checked = (waitUntil: Transport["waitUntil"]): Transport["waitUntil"] =>
  waitUntil &&
  ((work) => {
    try {
      waitUntil(work);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw invalid(`Pass waitUntil as (work) => ctx.waitUntil(work). It failed: ${reason}`, {
        cause: error,
      });
    }
  });

/**
 * In a browser, the whole URL that fetch reads the index from. Searches can run code from it, so
 * another origin has to be named in baseURL.
 */
function pageURL(from: unknown) {
  if (typeof from !== "string" && !(from instanceof URL)) return;
  // Tests in Node.js can imitate a page, but cannot import code from a URL.
  if (globalThis.process?.versions?.node) return;
  const page = globalThis.document?.baseURI ?? globalThis.location?.href;
  try {
    if (!page) return;
    const { href, origin } = new URL(rootOf(from), page);
    return origin === new URL(page).origin ? href : undefined;
  } catch {
    // Some pages, such as a worker made from a blob, have no address to start from.
    return;
  }
}

function transportOf(
  { destination }: Pick<ClientConfig<unknown, unknown>, "destination">,
  options: ClientOptions = {},
): Placed {
  checkClientOptions(options);
  // A binding that is not set must not read from the site instead.
  const site = destination.host.delivery === "bundled" && !("from" in options) ? "/" : undefined;
  const { from = site, fetch, files, range, cache, ...others } = options;
  const rest = { ...others, waitUntil: checked(options.waitUntil) };
  // A server can answer with a page instead of a file, which would stay in the cache.
  if (cache && (files || typeof from === "string" || from instanceof URL))
    throw invalid("cache needs from to be a bucket bound to a Worker, or a host such as s3()");
  if (files) {
    if (options.from !== undefined) throw invalid("pass from, or files and range, but not both");
    return { ...rest, files, range };
  }
  const read = readFrom(from, fetch);
  // Only versioned files have paths that never get other content.
  const kept = destination.host.delivery === "versioned" ? cache : undefined;
  return {
    ...rest,
    place: from instanceof URL ? from.href : from,
    baseURL: rest.baseURL ?? pageURL(from),
    ...(kept ? throughCache(read, kept, rest.waitUntil) : read),
  };
}

/** Holds the length of the content, because a request that ends early can leave a part of it. */
const lengthHeader = "X-Sdb-Length";
/**
 * Reads the files of a version through cache. Their paths contain a digest of the content, so they
 * never change. When the cache fails, the answer comes from the storage.
 */
function throughCache(
  { files, range }: FileReader,
  cache: FileCache,
  waitUntil: Transport["waitUntil"],
): FileReader {
  const through = async <T extends ArrayBuffer | null>(
    path: string,
    part: string,
    read: () => Promise<T>,
  ): Promise<T | ArrayBuffer> => {
    if (!path.startsWith(builds)) return read();
    // A cache does not store an answer to Range, so each part has a URL of its own.
    const url = `https://static-db-builder.invalid/${path}${part}`;
    try {
      const hit = await cache.match(url);
      const found = await hit?.arrayBuffer();
      if (found && String(found.byteLength) === hit?.headers.get(lengthHeader)) return found;
    } catch {}
    const data = await read();
    if (!data) return data;
    // The caller owns data and can detach it.
    const response = new Response(data.slice(0), {
      headers: {
        "Cache-Control": "public, max-age=86400",
        [lengthHeader]: String(data.byteLength),
      },
    });
    const written = (async () => cache.put(url, response))().catch(() => {});
    if (waitUntil) waitUntil(written);
    else await written;
    return data;
  };
  return {
    files: (path, signal) => through(path, "", () => files(path, signal)),
    range: (path, offset, length) =>
      through(path, `?offset=${offset}&length=${length}`, () => range(path, offset, length)),
  };
}

/** Keeps the credentials that a host got, for clients created later. */
const storages = new WeakMap<HostPlugin, Storage>();
function storageOf(host: HostPlugin): Storage {
  const storage = storages.get(host) ?? host.storage?.("search");
  if (!storage)
    throw invalid("from needs a host that sdb deploy uploads to, such as s3() from static-db-builder/host/s3");
  storages.set(host, storage);
  return storage;
}

export function readFrom(from: Place["from"] | undefined, fetcher?: Fetch): FileReader {
  if (typeof from === "string" || from instanceof URL) return overHttp(from, fetcher);
  if (from && "delivery" in from) {
    const storage = storageOf(from);
    return reader(async (path, range) => (await storage.read(path, range))?.data ?? null);
  }
  if (typeof from?.get !== "function")
    throw invalid("from must be a URL, a bucket bound to a Worker, or a host such as s3()");
  const get: Read = async (path, range) => {
    const found = await (range ? from.get(path, { range }) : from.get(path));
    return found ? found.arrayBuffer() : null;
  };
  // R2 can fail for a moment. The hosts for S3 and others try again by themselves.
  return reader((path, range) => get(path, range).catch(() => get(path, range)));
}

type Read = (path: string, range?: { offset: number; length: number }) => Promise<ArrayBuffer | null>;
/** Reads files and parts of files with one function, which returns null when there is no file. */
function reader(read: Read): FileReader {
  const get: Read = async (path, range) => {
    // Keeps a value from outside the app from reading other files with its permissions.
    if (!isPath(path)) throw invalid("invalid path " + JSON.stringify(path));
    try {
      return await read(path, range);
    } catch (error) {
      throw unread(error);
    }
  };
  return {
    files: (path) => get(path),
    range: async (path, offset, length) => {
      const data = await get(path, { offset, length });
      if (!data) throw new SdbError("SDB_MISSING_FILE", "404 " + path);
      if (data.byteLength !== length)
        throw new SdbError("SDB_READ_FAILED", "short range of " + path);
      return data;
    },
  };
}

const rootOf = (base: string | URL) => String(base).replace(/\/?$/, "/");

function overHttp(base: string | URL, own?: Fetch): FileReader {
  const root = rootOf(base);
  const fetcher: Fetch = own ?? ((url, init) => fetch(url, init));
  const failed = (path: string) => (error: unknown) => {
    // Only a page has an address that a relative URL can start from. fetch of the app may add one.
    if (!own && !globalThis.location && !/^[a-z][a-z\d+.-]*:/i.test(root))
      throw invalid(
        `Cannot read ${root + path} outside a browser. Pass from with the whole URL of the index, such as "https://example.com/"`,
        { cause: error },
      );
    throw unread(error, path);
  };
  const body = (path: string, response: Response) => response.arrayBuffer().catch(failed(path));
  // An async function, so that an error thrown before the request is caught as well.
  const request = async (path: string, init?: RequestInit) =>
    init ? fetcher(root + path, init) : fetcher(root + path);
  return {
    async files(path, signal) {
      const response = await request(path, signal ? { signal } : undefined).catch(failed(path));
      if (response.status === 404) return null;
      if (!response.ok) throw new SdbError("SDB_READ_FAILED", response.status + " " + path);
      return body(path, response);
    },
    async range(path, offset, length) {
      const headers = { Range: `bytes=${offset}-${offset + length - 1}` };
      const response = await request(path, { headers }).catch(failed(path));
      if (!response.ok)
        throw new SdbError(
          response.status === 404 ? "SDB_MISSING_FILE" : "SDB_READ_FAILED",
          response.status + " " + path,
        );
      const found = await body(path, response);
      // Some caches ignore Range and send the whole file with 200.
      const data = response.status === 206 ? found : found.slice(offset, offset + length);
      if (data.byteLength !== length)
        throw new SdbError("SDB_READ_FAILED", "short range of " + path);
      return data;
    },
  };
}

/**
 * The manifest of the version in use, such as to show when the data was updated. Pass it to
 * createClient as manifest to search the same version.
 */
export const loadManifest = async (
  config: Pick<ClientConfig<unknown, unknown>, "destination">,
  options?: ClientOptions,
): Promise<Manifest> => keptManifest(config.destination, transportOf(config, options));
