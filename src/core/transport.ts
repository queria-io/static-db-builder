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

export type ClientDestination =
  | Destination
  | (Omit<Destination, "pin"> & {
      host: HostPlugin & { delivery: "versioned" };
      pin: { current: true };
    });

// Resolve current once. All subsequent reads, including Range, use the immutable build.
export async function resolveClient(from: ClientDestination, io: Transport) {
  if ("current" in from.pin) {
    if (checkHost(from.host).delivery !== "versioned" || io.manifest)
      throw Error("current requires versioned files without a pinned manifest");
    const data = await io.files(currentKey);
    if (!data) throw Error("missing current.json");
    io.onRead?.(currentKey, data.byteLength);
    const { version, revision, preload } = JSON.parse(new TextDecoder().decode(data));
    if (typeof version !== "string" || !version) throw Error("invalid current.json");
    const base = revisionRoot(revision);
    const range = io.range;
    const pinned: Transport = {
      files: (path) => io.files(base + path),
      baseURL: io.baseURL && new URL(base, io.baseURL).href,
      range: range && ((path, offset, length) => range(base + path, offset, length)),
      onRead: io.onRead,
    };
    return {
      destination: { ...from, pin: { version: version as string } },
      io: pinned,
      revision: revision as string,
      preload: (preload ?? {}) as Record<string, readonly string[]>,
    };
  }
  const destination: Destination = { ...from, pin: from.pin };
  if (checkHost(destination.host).delivery === "bundled" && !io.manifest)
    return { destination, io: { ...io, manifest: await loadManifest(destination, io.files) } };
  return { destination, io };
}
