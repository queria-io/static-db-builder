import { fileName } from "./names.js";
/** What the place that serves the files allows. SDB plans the files with it and does not upload. */
export type HostPlugin = Readonly<{
  delivery: "bundled" | "versioned";
  maxFiles: number | null;
  maxFile: number;
  range: boolean;
  latencyMs: number | null;
  reserveFiles?: number;
}>;

export function checkHost(host: HostPlugin): HostPlugin {
  if (
    !host ||
    typeof host !== "object" ||
    (host.delivery !== "bundled" && host.delivery !== "versioned") ||
    typeof host.range !== "boolean" ||
    !Number.isSafeInteger(host.maxFile) ||
    host.maxFile < 1 ||
    (host.maxFiles !== null && (!Number.isSafeInteger(host.maxFiles) || host.maxFiles < 1)) ||
    (host.reserveFiles !== undefined &&
      (!Number.isSafeInteger(host.reserveFiles) ||
        host.reserveFiles < 0 ||
        host.maxFiles === null ||
        host.reserveFiles >= host.maxFiles)) ||
    (host.latencyMs !== null && (!Number.isFinite(host.latencyMs) || host.latencyMs < 0))
  )
    throw Error(
      "Invalid host. Use a host plugin, such as objectStorage() from static-db-builder/host/object-storage, or an object with the same settings",
    );
  return host;
}

export type Destination = {
  reader?: { versions: readonly number[] };
  host: HostPlugin;
  path: string;
  manifest: string;
  limits?: { maxFiles?: number; maxFile?: number; maxReadBytes?: number };
  pin: { version: string } | { bundled: true };
};
// A complete version is addressed by the digest of its layout and inventory.
// The only mutable key is the pointer. Keep publication and resolution symmetric.
export const currentKey = "current.json";
export function revisionRoot(revision: string) {
  if (typeof revision !== "string" || !/^[0-9a-f]{64}$/.test(revision))
    throw Error("invalid current.json revision");
  return "builds/" + revision + "/";
}

export function prefix(destination: Destination) {
  if (!/^[a-zA-Z0-9_-]+\.json$/.test(destination.manifest)) throw Error("invalid manifest name");
  if (checkHost(destination.host).delivery === "versioned" && !("version" in destination.pin))
    throw Error("pin the object version");
  if ("version" in destination.pin && !destination.pin.version) throw Error("missing version");
  const path = destination.path.split("/");
  if (!path.every((p) => /^[a-zA-Z0-9_-]+$/.test(p))) throw Error("invalid path");
  if ("bundled" in destination.pin && destination.pin.bundled !== true) throw Error("invalid pin");
  return destination.path;
}
export function location(destination: Destination, name: string) {
  return prefix(destination) + "/" + fileName(name);
}

export function assertReadable(destination: Destination, layout: { sdb: number }) {
  if (!(destination.reader?.versions ?? [1, 3, 4]).includes(layout.sdb))
    throw Error(
      "Unsupported manifest v" +
        layout.sdb +
        ". Update the deployed reader and destination.reader before publishing.",
    );
}
