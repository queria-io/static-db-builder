import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  contractOf,
  type EngineBuilder,
  type SeparateIndex,
  type SeparateMetadata,
} from "./engine.js";
import { fileName } from "./planner/layout.js";

async function count(dir: string) {
  let files = 0;
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!/^[A-Za-z0-9_.-]+$/.test(entry.name) || (!entry.isFile() && !entry.isDirectory()))
      throw Error("invalid engine file " + entry.name);
    if (entry.isFile()) files++;
  }
  return files;
}

/** Writes the declarations of an engine made with separate(). */
export const separateBuilder = (indexes: Record<string, SeparateIndex>): EngineBuilder => ({
  start:
    async ({ db, limits }) =>
    async ({ out, rows, usedFiles }) => {
      const metadata: SeparateMetadata = Object.create(null);
      const layouts: Record<string, unknown> = Object.create(null);
      let total = 0;
      for (const [name, index] of Object.entries(indexes)) {
        const dir = join(out, fileName(name));
        await mkdir(dir);
        const layout = await index.write({
          db,
          rows: rows(name),
          out: dir,
          limits: { ...limits, maxFiles: limits.maxFiles - usedFiles - total },
        });
        const files = await count(dir);
        if (!files) throw Error("empty engine output " + name);
        total += files;
        metadata[name] = { ...contractOf(index), ...(layout ? { layout } : {}) };
        if (layout) layouts[name] = layout;
      }
      return {
        metadata: () => metadata,
        count: total,
        ...(Object.keys(layouts).length ? { details: { layouts } } : {}),
      };
    },
  verify(metadata, _target, candidate) {
    const published = metadata as SeparateMetadata;
    const next = (candidate ?? metadata) as SeparateMetadata;
    for (const [name, index] of Object.entries(indexes))
      index.verify?.(published[name]?.layout ?? {}, next[name]?.layout ?? {});
  },
});
