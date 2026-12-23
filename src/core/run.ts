import { resolve } from "node:path";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import { entriesOf } from "./engine.js";
import type { LogicalSchema } from "./logical.js";
import { identifier } from "./names.js";
import {
  assertCheck,
  checkExpectations,
  checkSearch,
  local,
  type Check,
  type CheckTarget,
  type Files,
} from "./queries.js";
import { release, type Report } from "./release.js";
import { verifySource } from "./source-schema.js";
import {
  plugin,
  type SourceConfig as InputConfig,
  type SourceSnapshot,
} from "./source.js";
import { prefix } from "./host.js";
export type { InputConfig };

export type SourceConfig = Pick<InputConfig, "source" | "table" | "schema"> & {
  outDir?: string;
};
export type Context = {
  db: DuckDBConnection;
  schema: string;
  relation: string;
  input: SourceSnapshot;
};

export async function withSource<T>(
  config: SourceConfig,
  run: (ctx: Context) => Promise<T>,
  requested: readonly string[] = [],
) {
  const schema = identifier(config.schema ?? "main");
  const provider = await plugin(config.source);
  const instance = await DuckDBInstance.create(":memory:", {
    threads: "1",
    preserve_insertion_order: "true",
    memory_limit: "2048MiB",
  });
  try {
    const db = await instance.connect();
    try {
      const input = await provider.snapshot({
        db,
        schema,
        table: config.table,
        requested,
        outDir: config.outDir,
      });
      if (!input.version || !Object.hasOwn(input.tables, input.primary))
        throw Error("Missing source version or primary table " + input.primary);
      return await run({ db, schema, relation: input.tables[input.primary].relation, input });
    } finally {
      db.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}

/** What to write from an open source, and how the client opens it. */
export type Build<Q> = CheckTarget & {
  outDir: string;
  // The client type depends on the declarations, so check.answer annotates its db.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  check?: Check<Q, any, any> | false;
};

/** relations gives each table its own already typed rows. Default: the primary table. */
export async function buildOn<Q>(
  { db, relation, input }: Context,
  config: Build<Q>,
  {
    relations,
    table,
    report,
  }: {
    relations?: Record<string, string>;
    table?: string;
    report?: Report;
  } = {},
) {
  const { indexes, destination, check, outDir } = config;
  if (!outDir?.trim()) throw Error("missing output or indexes");
  if (check) assertCheck(check);
  const source = "sdb_source";
  const rows = (name: string) => relations?.[name] ?? source;
  return await release(db, outDir, input.version, input.createdAt ?? null, {
    destination,
    engines: config.engines,
    rows,
    report,
    sourceBytes:
      Object.keys(input.tables).length === 1 ? input.tables[input.primary].bytes : undefined,
    async prepare() {
      if (!relations)
        await db.run(`create or replace temp table ${source} as select * from ${relation}`);
      const checked = new Set<LogicalSchema>();
      for (const [name, { logical }] of entriesOf(indexes)) {
        if (!logical || checked.has(logical)) continue;
        await verifySource(db, rows(name), relations ? name : (table ?? name), logical);
        checked.add(logical);
      }
    },
    replay:
      check && check.inputs
        ? (dir, unlimited) =>
            checkSearch(
              unlimited ? { ...check, reference: null } : check,
              local(dir, destination),
              config,
              unlimited,
            )
        : undefined,
    beforeSwitch: async (dir) => {
      if (check && check.expect) await checkExpectations({ expect: check.expect }, local(dir, destination), config);
    },
  });
}

/** Replays the configured queries against an index, wherever its files are. */
export async function checkFiles<Q>(config: Build<Q>, check: Check<Q>, files: Files) {
  if (check.inputs) await checkSearch(check, files, config);
  if (check.expect) await checkExpectations({ expect: check.expect }, files, config);
}

// Replay configured queries against the existing output without resolving the source or writing.
export async function checkOutput<Q>(config: Build<Q>) {
  const { check, outDir, destination } = config;
  if (!check) throw Error("sdb check needs check in the config, such as check.expect");
  assertCheck(check);
  if (!outDir?.trim()) throw Error("missing output");
  await checkFiles(config, check, local(resolve(outDir, prefix(destination)), destination));
}
