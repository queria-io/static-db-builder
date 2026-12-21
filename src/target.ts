import { identifier } from "./planner/layout.js";
/** Hard ceilings, plus optional local planning assumptions. */
export type TargetPlugin = Readonly<{
  delivery: "bundled" | "versioned";
  maxFiles: number | null;
  maxFile: number;
  range: boolean;
  latencyMs: number | null;
  reserveFiles?: number;
}>;

export const workersAssets = Object.freeze({
  delivery: "bundled",
  maxFiles: 100_000,
  reserveFiles: 5_000,
  maxFile: 25 * 1024 ** 2,
  range: false,
  latencyMs: null,
} satisfies TargetPlugin);
export const r2 = Object.freeze({
  delivery: "versioned",
  maxFiles: null,
  maxFile: 5 * 1024 ** 4 - 5 * 1024 ** 3,
  range: true,
  latencyMs: null,
} satisfies TargetPlugin);

export function targetPlugin(host: Target["host"]): TargetPlugin {
  if (host === "workers-assets") return workersAssets;
  if (host === "r2") return r2;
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
    throw Error("invalid target plugin");
  return host;
}

export type Target = {
  reader?: { versions: readonly number[]; formats: readonly ("json" | "parquet")[] };
  host: "workers-assets" | "r2" | TargetPlugin;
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

export function prefix(target: Target) {
  if (!/^[a-zA-Z0-9_-]+\.json$/.test(target.manifest)) throw Error("invalid target");
  if (targetPlugin(target.host).delivery === "versioned" && !("version" in target.pin))
    throw Error("pin the object version");
  if ("version" in target.pin && !target.pin.version) throw Error("missing version");
  const path = target.path.split("/");
  if (!path.every((p) => /^[a-zA-Z0-9_-]+$/.test(p))) throw Error("invalid path");
  if ("bundled" in target.pin && target.pin.bundled !== true) throw Error("invalid pin");
  return target.path;
}
export function location(target: Target, name: string) {
  return prefix(target) + "/" + identifier(name);
}

export function assertReadable(
  target: Target,
  layout: { sdb: number; format?: "json" | "parquet" },
) {
  const format = layout.format ?? "parquet";
  const reader = target.reader ?? { versions: [1, 3, 4], formats: ["json", "parquet"] };
  if (!reader.versions.includes(layout.sdb) || !reader.formats.includes(format))
    throw Error(
      "Unsupported manifest v" +
        layout.sdb +
        " (" +
        format +
        "). Update the deployed reader and destination.reader before publishing.",
    );
}
