import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { signature as columnSignature } from "./planner/schema.js";
import { parquetMetadata } from "hyparquet";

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
export function scan(
  root: string,
  manifest: string,
  inspect?: (table: string, name: string, data: Uint8Array) => void,
  directories: Record<string, number> = {},
  json = false,
  native: ReadonlySet<string> = new Set(),
) {
  const expected = new Map(Object.entries(directories));
  const inventory = new Map<string, string>();
  const columns: Record<string, string[][]> = {};
  const parts: Record<string, { bytes: number; files: number; maxFile: number; skew: number }> = {};
  const schemas = new Map<string, string>();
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
    if (!name.endsWith(json ? ".json" : ".parquet")) throw Error("unexpected asset " + name);
    const table = name.split(/[/.]/)[0],
      data = readFileSync(path);
    inspect?.(table, name, data);
    if (!json) {
      const fields = parquetMetadata(data).schema,
        signature = JSON.stringify(fields);
      if (schemas.has(table) && schemas.get(table) !== signature)
        throw Error("column mismatch " + name);
      if (!schemas.has(table)) {
        schemas.set(table, signature);
        columns[table] = columnSignature(fields);
      }
    }
    inventory.set(name, createHash("sha256").update(data).digest("hex"));
    const p = (parts[table] ??= { bytes: 0, files: 0, maxFile: 0, skew: 0 });
    p.bytes += data.length;
    p.files++;
    p.maxFile = Math.max(p.maxFile, data.length);
    bytes += data.length;
    maxFile = Math.max(maxFile, data.length);
  }
  if (expected.size) throw Error("missing prefix directory");
  for (const p of Object.values(parts)) p.skew = (p.files * p.maxFile) / p.bytes;
  return {
    columns,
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
