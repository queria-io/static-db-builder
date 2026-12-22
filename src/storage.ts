import type { LogicalSchema } from "./logical.js";
import type { openTables } from "./parquet-client.js";
import type { readPlanner, Tables } from "./planner/plan.js";
import type { Manifest } from "./planner/transport.js";
import type { defaultPlanner } from "./planner/write.js";
import type { Target } from "./target.js";

/** How the tables of a plugin are divided, written and read. The build core gets it from the plugin. */
export type TableStorage = Omit<typeof readPlanner, "open"> & {
  open?: typeof readPlanner.open;
  write: typeof defaultPlanner;
  /** Rows of one file, before the logical types are applied. */
  decode<T>(manifest: Manifest, target: Target, path: string, file: ArrayBuffer): Promise<T[]>;
  openTables: typeof openTables;
};

const none = (): never => {
  throw Error("No search plugin stores tables");
};

/** For builds in which every plugin writes its own files. */
export const noTables: TableStorage = {
  plan(indexes, auxiliary = {}): Tables {
    return Object.keys(indexes).length || Object.keys(auxiliary).length ? none() : {};
  },
  schemas: (_tables: Tables, logical: Record<string, LogicalSchema>) => logical,
  verify: (_tables, actual) => actual.version,
  write:
    ({ version }) =>
    async () => ({
      manifest: { sdb: 1, version, tables: {} },
      inspect: (name) => {
        throw Error("unexpected asset " + name);
      },
      columns: {},
      count: 0,
      checked: {},
      verifyMs: 0,
      constrained: {},
      directoryCosts: {},
      bucketOverrides: {},
    }),
  decode: none,
  openTables: none,
};
