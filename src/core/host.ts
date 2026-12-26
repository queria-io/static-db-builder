import { tableName } from "./names.js";
/** Files at the destination, by path from the root of the index. */
export type Storage = {
  /** Null when there is no object. */
  read(
    path: string,
    range?: { offset: number; length: number },
  ): Promise<{ data: ArrayBuffer; etag: string } | null>;
  /**
   * expected is the etag of the object to replace, or null when none may exist yet.
   * Returns false when the destination has something else, and writes nothing.
   */
  write(path: string, data: Uint8Array, options: WriteOptions): Promise<boolean>;
  list(prefix: string): Promise<{ path: string; bytes: number }[]>;
  /** Does nothing when there is no object. */
  remove(path: string): Promise<void>;
};
export type WriteOptions = { type: string; cache: string; expected?: string | null };

/** What the place that serves the files allows. SDB plans the files with it. */
export type HostPlugin = Readonly<{
  delivery: "bundled" | "versioned";
  maxFiles: number | null;
  maxFile: number;
  range: boolean;
  reserveFiles?: number;
  /**
   * Folder on this machine that the build writes. Default "./public/sdb", or "./.sdb/build/data"
   * when sdb deploy copies the files from there.
   */
  directory?: string;
  /**
   * Opens the destination for sdb deploy. Without it, sdb only builds the files. createClient
   * opens it for "search", where a person waits for the answer, so reads give up sooner.
   */
  storage?: (use?: "deploy" | "search") => Storage;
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
    (host.directory !== undefined && typeof host.directory !== "string")
  )
    throw Error(
      "Invalid host. Use a host plugin, such as objectStorage() from static-db-builder/host/object-storage, or an object with the same settings",
    );
  return host;
}

export type Destination = {
  host: HostPlugin;
  path: string;
  manifest: string;
  limits?: { maxFiles?: number; maxFile?: number; maxReadBytes?: number };
  /** contract names the apps that can read the version. See currentKey. */
  pin: { version: string; contract?: string } | { bundled: true };
};
// A complete version is addressed by the digest of its layout and inventory.
// The only mutable keys are the pointers. Keep publication and resolution symmetric.
/**
 * The pointer to the version in use. Generated code follows the pointer of its own contract, a
 * digest of its columns, searches and formats. Changing them leaves deployed apps on the version
 * that they can read.
 */
export function currentKey(contract: string | true = true) {
  if (contract === true) return "current.json";
  if (!/^[0-9a-f]{16}$/.test(contract)) throw Error("invalid contract " + contract);
  return `current/${contract}.json`;
}
/** Holds the files of versions. The path of a file under it never gets other content. */
export const builds = "builds/";
export function revisionRoot(revision: string) {
  if (typeof revision !== "string" || !/^[0-9a-f]{64}$/.test(revision))
    throw Error("invalid current.json revision");
  return builds + revision + "/";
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
/**
 * Where the files of a build are. An index that ships with the app keeps only its manifest at a
 * fixed path. The other files are in a folder named after the build, so that a new manifest never
 * reads a file of an older build. A versioned index has builds/<revision>/ for the same purpose.
 */
export function filesRoot(destination: Destination, revision?: string) {
  const root = prefix(destination);
  if (destination.host.delivery === "versioned") return root;
  return root + "/" + buildFolder(revision);
}
export function buildFolder(revision?: string) {
  if (!/^[0-9a-f]{64}$/.test(revision ?? "")) throw Error("The manifest has no valid revision");
  return revision!.slice(0, 16);
}
/** Each part of a table name is a folder: items.search.terms is in items/search/terms. */
export const tableFolder = (name: string) => tableName(name).replaceAll(".", "/");
export function location(destination: Destination, name: string) {
  return prefix(destination) + "/" + tableFolder(name);
}
/** The table of a file, from its path in the folder of the engine. File names are numbers. */
export function tableOfFile(path: string) {
  const parts = path.split("/");
  const file = parts.pop()!.split(".")[0];
  if (!/^[0-9]+$/.test(file)) parts.push(file);
  return parts.filter((part) => !/^[0-9]+$/.test(part)).join(".");
}
