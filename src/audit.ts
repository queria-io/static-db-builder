import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

export type Limits = { maxFiles: number; maxFile: number };
export function enforce(s: { files: number; maxFile: number }, limits: Limits) {
  if (s.files > limits.maxFiles)
    throw Error(
      "file count budget: " +
        s.files +
        " > destination.limits.maxFiles=" +
        limits.maxFiles +
        ". Reduce buckets or raise the limit within host constraints.",
    );
  if (s.maxFile > limits.maxFile)
    throw Error(
      "file size budget: " +
        s.maxFile +
        " > destination.limits.maxFile=" +
        limits.maxFile +
        " bytes. Increase buckets or change the target.",
    );
}
/** inspect checks a file by its own format and returns the group it is counted in. */
export function scan(
  root: string,
  manifest: string,
  inspect: (name: string, data: Uint8Array) => string,
  directories: Record<string, number> = {},
  native: ReadonlySet<string> = new Set(),
) {
  const expected = new Map(Object.entries(directories));
  const inventory = new Map<string, string>();
  const parts: Record<string, { bytes: number; files: number; maxFile: number; skew: number }> = {};
  let bytes = 0,
    maxFile = 0;
  for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue;
    const path = join(file.parentPath, file.name),
      name = relative(root, path);
    if (!file.isFile()) throw Error("unexpected link " + name);
    if (name === manifest) continue;
    if (native.has(name) || expected.has(name)) {
      const data = readFileSync(path);
      if (expected.has(name) && data.length !== expected.get(name))
        throw Error("directory size " + name);
      inventory.set(name, createHash("sha256").update(data).digest("hex"));
      bytes += data.length;
      maxFile = Math.max(maxFile, data.length);
      expected.delete(name);
      continue;
    }
    const data = readFileSync(path);
    const group = inspect(name, data);
    inventory.set(name, createHash("sha256").update(data).digest("hex"));
    const p = (parts[group] ??= { bytes: 0, files: 0, maxFile: 0, skew: 0 });
    p.bytes += data.length;
    p.files++;
    p.maxFile = Math.max(p.maxFile, data.length);
    bytes += data.length;
    maxFile = Math.max(maxFile, data.length);
  }
  if (expected.size) throw Error("missing prefix directory");
  for (const p of Object.values(parts)) p.skew = (p.files * p.maxFile) / p.bytes;
  return {
    inventory,
    finish(body: string) {
      inventory.set(manifest, createHash("sha256").update(body).digest("hex"));
      return {
        bytes: bytes + Buffer.byteLength(body),
        files: inventory.size,
        maxFile: Math.max(maxFile, Buffer.byteLength(body)),
        maxSkew: Math.max(0, ...Object.values(parts).map((p) => p.skew)),
        parts,
      };
    },
  };
}
export function compare(a: Map<string, string>, b: Map<string, string>) {
  const diff = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));
  if (diff.length) throw Error("rebuild mismatch " + diff.length + " files, first " + diff[0]);
  return diff.length;
}
