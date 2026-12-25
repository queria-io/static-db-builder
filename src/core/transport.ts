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
  sdb: number;
  version: string;
  revision?: string;
  created_at?: string | null;
  bytes?: number;
  files?: number;
  engines: Record<string, { format: number; metadata: unknown }>;
};
export const manifestFormat = 5;
export type Transport = {
  manifest?: Manifest;
  files: (path: string) => Promise<ArrayBuffer | null>;
  baseURL?: string;
  onRead?: (path: string, bytes: number) => void;
  range?: (path: string, offset: number, length: number) => Promise<ArrayBuffer>;
  /**
   * Keeps what a search reads once per version, such as the index file of the sstable engine, for
   * clients created later. Holds finished values only, never a read that another request started.
   */
  memory?: Map<string, unknown>;
};

export function assertManifest(destination: Destination, manifest: Manifest, revision?: string) {
  if (manifest.sdb !== manifestFormat || !manifest.engines)
    throw Error(
      `Unsupported manifest v${manifest.sdb}. Build the index and deploy the client with the same version of static-db-builder.`,
    );
  if (
    !manifest.version ||
    ("version" in destination.pin && destination.pin.version !== manifest.version)
  )
    throw Error("invalid index version");
  if (revision && manifest.revision !== revision) throw Error("current revision mismatch");
}

/** The manifest of the version in use. Pass it to several clients to read that version again. */
export async function loadManifest(
  destination: ClientDestination,
  files: Transport["files"],
): Promise<Manifest> {
  const { pin } = destination;
  if ("current" in pin) {
    const { version, revision } = await readPointer(pin.current, files);
    const pinned = { ...destination, pin: { version } };
    const root = revisionRoot(revision);
    const manifest = await loadManifest(pinned, (path) => files(root + path));
    assertManifest(pinned, manifest, revision);
    return manifest;
  }
  const data = await files(prefix({ ...destination, pin }) + "/" + destination.manifest);
  if (!data) throw Error("missing index version");
  return JSON.parse(new TextDecoder().decode(data));
}

/** What a pointer selects. */
export type Selected = {
  version: string;
  revision: string;
  preload: Record<string, readonly string[]>;
};
/** versions is a list so that a later release can divide users among several versions. */
export const encodePointer = ({ version, revision, preload }: Selected) =>
  new TextEncoder().encode(
    JSON.stringify({ versions: [{ version, revision, preload, percent: 100 }] }),
  );
export function decodePointer(data: ArrayBuffer): Selected {
  const found = JSON.parse(new TextDecoder().decode(data)).versions?.[0];
  if (typeof found?.version !== "string" || !found.version) throw Error("invalid current.json");
  return { version: found.version, revision: found.revision, preload: found.preload ?? {} };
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
  const data = await files(key);
  if (!data)
    throw Error(`missing ${key}. Run sdb deploy with the settings that this app was built with`);
  onRead?.(key, data.byteLength);
  return decodePointer(data);
}

// Resolve current once. All subsequent reads, including Range, use the immutable build.
export async function resolveClient(from: ClientDestination, io: Transport) {
  if ("current" in from.pin) {
    if (checkHost(from.host).delivery !== "versioned")
      throw Error("current requires versioned files");
    const { manifest } = io;
    const { version, revision, preload } = manifest
      ? // The engines read their metadata first, so nothing has to be loaded early.
        { version: manifest.version, revision: manifest.revision ?? "", preload: undefined }
      : await readPointer(from.pin.current, io.files, io.onRead);
    const base = revisionRoot(revision);
    const range = io.range;
    const pinned: Transport = {
      manifest,
      files: (path) => io.files(base + path),
      baseURL: io.baseURL && new URL(base, io.baseURL).href,
      range: range && ((path, offset, length) => range(base + path, offset, length)),
      onRead: io.onRead,
      memory: io.memory,
    };
    return {
      destination: { ...from, pin: { version } },
      io: pinned,
      revision,
      preload,
    };
  }
  const destination: Destination = { ...from, pin: from.pin };
  if (checkHost(destination.host).delivery === "bundled" && !io.manifest)
    return { destination, io: { ...io, manifest: await loadManifest(destination, io.files) } };
  return { destination, io };
}
