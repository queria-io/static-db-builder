import type { DuckDBConnection } from "@duckdb/node-api";
import { checkExact, checkPrefix, checkReads } from "../../../core/check.js";
import type { EngineBuilder } from "../../../core/engine.js";
import type { LogicalSchema } from "../../../core/logical.js";
import { directoryName, directoryPath } from "./planner/directory.js";
import { automatic, readPlanner, type Planner, type Tables } from "./planner/plan.js";
import type { Layout } from "./planner/reader.js";
import { defaultPlanner, type WritePlanner } from "./planner/write.js";
import type { Layouts } from "./planner/file-layout.js";

type Columns = Record<string, readonly (readonly string[])[]>;
export type ParquetBuild = {
  tables: Tables;
  logical?: Record<string, LogicalSchema>;
  planner?: Planner & { write?: WritePlanner };
  /** Makes the rows of each physical table, by table name. */
  prepare?(source: {
    sizing: import("./prepare.js").BatchSizing;
    db: DuckDBConnection;
    tables: Tables;
    rows(table: string): string;
  }): Promise<Record<string, string>>;
  /** Tables found in the source. Optional tables outside it are left out. */
  available?(): ReadonlySet<string> | Promise<ReadonlySet<string>>;
  schema?: string;
  overrides?: Layouts;
  /** Expected physical columns. A difference stops the build. */
  columns?: Columns;
};

/** Writes tables as Parquet files, dividing them to fit the file and read limits. */
export function parquetBuilder(config: ParquetBuild): EngineBuilder {
  const { tables, logical = {}, columns: expected } = config;
  const planner = { ...readPlanner, write: defaultPlanner, ...config.planner };
  const kinds = Object.values(tables);
  const sorted = kinds.some((t) => t.kind === "sorted");
  return {
    adjustsFiles: true,
    async start({ db, destination, version, limits, sourceBytes }) {
      const available = await config.available?.();
      const selected = Object.fromEntries(
        Object.entries(tables).filter(([name, t]) => !t.optional || available?.has(name)),
      );
      const write = planner.write({
        db,
        tables: selected,
        limits: { ...limits },
        schema: config.schema ?? "main",
        destination,
        version,
        sourceBytes,
        layouts: config.overrides,
        logical,
      });
      let prepared: Record<string, string> = {};
      return async ({ out, temp, rows, copied, usedFiles, verify }) => {
        const sizes: Record<string, number> = Object.create(null);
        const sizing = {
          temp,
          targetBytes: Math.min(limits.maxReadBytes, limits.maxFile),
          files: Math.max(1, Math.floor((limits.maxFiles - usedFiles) / kinds.length)),
          sizes,
        };
        prepared = (await config.prepare?.({ db, tables: selected, rows, sizing })) ?? {};
        const written = await write({
          // The planner counts the manifest itself.
          postingRows: sizes,
          reservedFiles: usedFiles - 1,
          out,
          temp,
          prepared,
          copied,
          verify,
        });
        const { manifest: layout, inspect, columns: physical } = written;
        if (layout.version !== version) throw Error("unexpected manifest version");
        const directories = Object.entries(layout.directories ?? {}).flatMap(([name, dir]) =>
          dir.pages.map((page, i) => [directoryName(name, i), page.bytes] as const),
        );
        return {
          inspect,
          expected: Object.fromEntries(directories),
          count: written.count,
          preload: Object.keys(layout.directories ?? {}).sort(),
          constrained: written.constrained,
          checked: written.checked,
          verifyMs: written.verifyMs,
          details: {
            postingRows: sizes,
            directories: directories.length,
            allocation: layout.allocation,
            directoryCosts: written.directoryCosts,
            bucketOverrides: written.bucketOverrides,
            // Files whose number of partitions tables.<name>.layout.buckets can change.
            hashBuckets: Object.fromEntries(
              Object.entries(selected).flatMap(([name, t]) => {
                const found = layout.tables[name];
                return t.kind === "hash" && t.buckets === "auto" && found?.kind === "hash"
                  ? [[name, found.buckets]]
                  : [];
              }),
            ),
          },
          metadata() {
            const own = Object.fromEntries(
              Object.entries(logical).filter(([name]) => Object.hasOwn(selected, name)),
            );
            if (Object.keys(own).length) layout.logical = own;
            if (layout.ranges && !limits.range) throw Error("the host does not support range reads");
            const columns: Columns = {};
            for (const name of Object.keys(selected)) {
              const fields = physical[name] ?? expected?.[name] ?? [];
              if (expected && JSON.stringify(expected[name]) !== JSON.stringify(fields))
                throw Error("incompatible columns " + name);
              columns[name] = fields;
            }
            return { ...layout, columns };
          },
        };
      };
    },
    verify(metadata, destination, candidate) {
      const columns = expected ?? (candidate as Layout | undefined)?.columns;
      planner.verify(tables, metadata as Layout, destination, columns as Columns | undefined);
    },
    startup: (metadata, destination) =>
      sorted
        ? Object.keys((metadata as Layout).directories ?? {}).map((name) =>
            directoryPath(destination, name, 0),
          )
        : null,
    compare(base, trial, sentinels, growth) {
      // Fixed layouts follow the byte budget and growth limit of every other engine.
      if (!automatic(tables)) return false;
      if (!base) return true;
      if (sorted) checkPrefix(base, trial);
      else checkExact(base, trial);
      // Keep the per-sentinel fan-out guard for batch reads across filter values.
      if (kinds.some((t) => t.batchSize)) checkReads(base, trial, sentinels, growth);
      return true;
    },
  };
}
