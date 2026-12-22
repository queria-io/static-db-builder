import type { Layout, Read, RangeRead } from "./reader.js";
import {
  currentKey,
  revisionRoot,
  prefix,
  targetPlugin,
  type Target,
  type TargetPlugin,
} from "../target.js";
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
