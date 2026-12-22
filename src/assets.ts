import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { fileName } from "./planner/layout.js";
import { assetContract, type AssetEngine } from "./engine.js";
import type { Layout } from "./planner/reader.js";

export async function writeAssets(
  db: DuckDBConnection,
  out: string,
  assets: Record<string, AssetEngine>,
  limits: { maxReadBytes: number; maxFile: number; maxFiles: number },
  /** Rows by index name. Indexes not listed read the shared source. */
  relations: Record<string, string> = {},
) {
  const files = new Set<string>();
  const layout: Pick<Layout, "assets" | "assetLayouts"> = {};
  for (const [name, index] of Object.entries(assets)) {
    const root = "assets/" + fileName(name);
    const dir = join(out, root);
    await mkdir(dir, { recursive: true });
    const own = await index.write({
      db,
      rows: relations[name] ?? "sdb_source",
      out: dir,
      limits: { ...limits, maxFiles: limits.maxFiles - files.size },
    });
    if (own) (layout.assetLayouts ??= Object.create(null))[name] = own;
    let count = 0;
    for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!/^[A-Za-z0-9_.-]+$/.test(entry.name) || (!entry.isFile() && !entry.isDirectory()))
        throw Error("invalid engine file " + entry.name);
      if (entry.isDirectory()) continue;
      const path = join(entry.parentPath, entry.name).slice(out.length + 1);
      files.add(path);
      count++;
    }
    if (!count) throw Error("empty engine output " + name);
    (layout.assets ??= Object.create(null))[name] = assetContract(index);
  }
  return { files, layout };
}
