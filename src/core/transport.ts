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

export async function loadManifest(
  destination: Destination,
  files: Transport["files"],
): Promise<Manifest> {
  const data = await files(prefix(destination) + "/" + destination.manifest);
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

// Resolve current once. All subsequent reads, including Range, use the immutable build.
export async function resolveClient(from: ClientDestination, io: Transport) {
  if ("current" in from.pin) {
    if (checkHost(from.host).delivery !== "versioned" || io.manifest)
      throw Error("current requires versioned files without a pinned manifest");
    const key = currentKey(from.pin.current);
    const data = await io.files(key);
    if (!data)
      throw Error(`missing ${key}. Run sdb deploy with the settings that this app was built with`);
    io.onRead?.(key, data.byteLength);
    const { version, revision, preload } = decodePointer(data);
    const base = revisionRoot(revision);
    const range = io.range;
    const pinned: Transport = {
      files: (path) => io.files(base + path),
      baseURL: io.baseURL && new URL(base, io.baseURL).href,
      range: range && ((path, offset, length) => range(base + path, offset, length)),
      onRead: io.onRead,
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
