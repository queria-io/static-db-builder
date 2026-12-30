import { parseFile, SdbError } from "./errors.js";
import {
  currentKey,
  revisionRoot,
  prefix,
  checkHost,
  type Destination,
  type HostPlugin,
} from "./host.js";

/** SDB reads these fields. metadata belongs to the engine that wrote it. */
export type Manifest = {
  /**
   * Changes only when earlier clients can no longer read the index. Clients ignore fields that they
   * do not know, so new fields do not change it. Each engine has a format of its own as well.
   */
  format: number;
  /** The version of the data that was read. */
  sourceVersion: string;
  sourceCreatedAt?: string | null;
  /** The version of the index: a digest of its files. */
  revision?: string;
  bytes?: number;
  files?: number;
  engines: Record<string, { format: number; metadata: unknown }>;
};
export const manifestFormat = 6;
/** Where and when a read happened. Times are from performance.now(), in milliseconds. */
export type ReadDetail = {
  start: number;
  end: number;
  /** The first byte, for a read of a part of a file. */
  offset?: number;
};
/** Runs a read and reports it. A missing file is not reported. */
export async function reported<T extends ArrayBuffer | null>(
  onRead: Transport["onRead"],
  path: string,
  read: () => Promise<T>,
  offset?: number,
): Promise<T> {
  if (!onRead) return read();
  const start = performance.now();
  const data = await read();
  const end = performance.now();
  if (data) onRead(path, data.byteLength, { start, end, ...(offset === undefined ? {} : { offset }) });
  return data;
}
export type Transport = {
  manifest?: Manifest;
  files: (path: string, signal?: AbortSignal) => Promise<ArrayBuffer | null>;
  baseURL?: string;
  onRead?: (path: string, bytes: number, detail: ReadDetail) => void;
  range?: (path: string, offset: number, length: number) => Promise<ArrayBuffer>;
  /**
   * For servers that create a client for each request. Keeps the version in use, and what a search
   * reads once per version, such as the index file of the sstable engine, for clients created
   * later. Holds finished values only, because in Cloudflare Workers a request cannot wait for a
   * read that another request started.
   */
  memory?: Map<string, unknown>;
  /** Milliseconds after which the version in memory is looked up again. Default 60,000. */
  maxAge?: number;
  /**
   * Continues work after the response, such as waitUntil of Cloudflare Workers. With it, a request
   * does not wait for the version in memory to be looked up again, or for a write to cache.
   */
  waitUntil?: (work: Promise<unknown>) => void;
};
/** place tells apart what is read: a URL as text, or the bucket or host itself. Own files have none, and own fetch is not compared. */
export type Placed = Transport & { place?: unknown };

export function assertManifest(destination: Destination, manifest: Manifest, revision?: string) {
  if (manifest.format !== manifestFormat || !manifest.engines)
    throw new SdbError("SDB_INCOMPATIBLE_INDEX", 
      `The index has format ${manifest.format}, but this client reads format ${manifestFormat}. Build the index and deploy the app with the same version of static-db-builder.`,
    );
  if (
    !manifest.sourceVersion ||
    ("version" in destination.pin && destination.pin.version !== manifest.sourceVersion)
  )
    throw new SdbError("SDB_INCOMPATIBLE_INDEX", "invalid index version");
  if (revision && manifest.revision !== revision) throw new SdbError("SDB_INCOMPATIBLE_INDEX", "current revision mismatch");
}

/** The manifest of the version in use. Pass it to several clients to read that version again. */
export async function loadManifest(
  destination: ClientDestination,
  files: Transport["files"],
  onRead?: Transport["onRead"],
): Promise<Manifest> {
  const { pin } = destination;
  if ("current" in pin) {
    const { sourceVersion, revision } = await readPointer(pin.current, files, onRead);
    const pinned = { ...destination, pin: { version: sourceVersion } };
    const root = revisionRoot(revision);
    const manifest = await loadManifest(pinned, (path) => files(root + path), onRead);
    assertManifest(pinned, manifest, revision);
    return manifest;
  }
  const path = prefix({ ...destination, pin }) + "/" + destination.manifest;
  const data = await reported(onRead, path, () => files(path));
  if (!data) throw new SdbError("SDB_MISSING_FILE", "missing index version");
  return parseFile(path, () => JSON.parse(new TextDecoder().decode(data)));
}

/** Keys of memory that belong to no version. A revision never starts with this. */
export const versionKeys = "current ";

/** loadManifest() through memory. When a later lookup fails, the version in memory stays in use. */
export async function keptManifest(
  destination: ClientDestination,
  {
    files,
    memory,
    maxAge = 60_000,
    onRead,
    waitUntil,
    place,
  }: Pick<Placed, "files" | "memory" | "maxAge" | "onRead" | "waitUntil" | "place">,
): Promise<Manifest> {
  if (!memory) return loadManifest(destination, files, onRead);
  const { pin, path, manifest: name } = destination;
  const key = versionKeys + JSON.stringify([pin, path, name]);
  const found = memory.get(key) as { manifest: Manifest; at: number; place: unknown } | undefined;
  // Another place can hold the data of another user, with the same searches.
  const kept = found?.place === place ? found : undefined;
  const at = Date.now();
  if (kept && at - kept.at < maxAge) return kept.manifest;
  // Requests that arrive during the lookup use the version in memory.
  if (kept) memory.set(key, { ...kept, at });
  const look = async () => {
    const manifest = await loadManifest(destination, files, onRead);
    memory.set(key, { manifest, at, place });
    return manifest;
  };
  if (!kept) return look();
  const looked = look().catch(() => kept.manifest);
  if (!waitUntil) return looked;
  waitUntil(looked);
  return kept.manifest;
}

/** What a pointer selects. */
export type Selected = {
  sourceVersion: string;
  revision: string;
  preload: Record<string, readonly string[]>;
};
/**
 * The format of the pointer. The contract includes it, so apps that read an earlier format keep a
 * pointer of their own.
 */
export const pointerFormat = 1;
/** versions is a list so that a later release can divide users among several versions. */
export const encodePointer = ({ revision, sourceVersion, preload }: Selected) =>
  new TextEncoder().encode(
    JSON.stringify({
      format: pointerFormat,
      versions: [{ revision, sourceVersion, preload, percent: 100 }],
    }),
  );
export function decodePointer(data: ArrayBuffer): Selected {
  const { format, versions } = JSON.parse(new TextDecoder().decode(data));
  if (format !== pointerFormat)
    throw new SdbError("SDB_INCOMPATIBLE_INDEX", 
      `The file that names the version in use has format ${format}, but this client reads format ${pointerFormat}. Run sdb deploy with the version of static-db-builder that the app uses.`,
    );
  // Reading the first of several versions would send every user to it.
  if (versions?.length !== 1 || versions[0].percent !== 100)
    throw new SdbError("SDB_INCOMPATIBLE_INDEX", "This client cannot divide users among versions. Update static-db-builder in the app.");
  const { sourceVersion, revision, preload = {} } = versions[0];
  if (typeof sourceVersion !== "string" || !sourceVersion) throw new SdbError("SDB_INCOMPATIBLE_INDEX", "invalid current.json");
  return { sourceVersion, revision, preload };
}

export type ClientDestination =
  | Destination
  | (Omit<Destination, "pin"> & {
      host: HostPlugin & { delivery: "versioned" };
      pin: { current: true | string };
    });

async function readPointer(
  contract: true | string,
  files: Transport["files"],
  onRead?: Transport["onRead"],
): Promise<Selected> {
  const key = currentKey(contract);
  const data = await reported(onRead, key, () => files(key));
  if (!data)
    throw new SdbError("SDB_MISSING_FILE", `missing ${key}. Run sdb deploy with the settings that this app was built with`);
  return parseFile(key, () => decodePointer(data));
}

// Resolve current once. All subsequent reads, including Range, use the immutable build.
export async function resolveClient(from: ClientDestination, io: Placed) {
  if ("current" in from.pin) {
    if (checkHost(from.host).delivery !== "versioned")
      throw Error("current requires versioned files");
    // Without memory, the pointer names the files to load early, and the manifest is read with them.
    const manifest = io.manifest ?? (io.memory && (await keptManifest(from, io)));
    const { sourceVersion, revision, preload } = manifest
      ? // The engines read their metadata first, so nothing has to be loaded early.
        { ...manifest, revision: manifest.revision ?? "", preload: undefined }
      : await readPointer(from.pin.current, io.files, io.onRead);
    const base = revisionRoot(revision);
    const range = io.range;
    const pinned: Transport = {
      manifest,
      files: (path, signal) => io.files(base + path, signal),
      baseURL: io.baseURL && new URL(base, io.baseURL).href,
      range: range && ((path, offset, length) => range(base + path, offset, length)),
      onRead: io.onRead,
      memory: io.memory,
    };
    return {
      destination: { ...from, pin: { version: sourceVersion } },
      io: pinned,
      revision,
      preload,
    };
  }
  const destination: Destination = { ...from, pin: from.pin };
  if (checkHost(destination.host).delivery === "bundled" && !io.manifest)
    return { destination, io: { ...io, manifest: await keptManifest(destination, io) } };
  return { destination, io };
}
