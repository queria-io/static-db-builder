import { openTables } from "./parquet-client.js";
import { readPlanner } from "./planner/plan.js";
import { decodeFile, tableOf } from "./planner/table-transport.js";
import { defaultPlanner } from "./planner/write.js";
import type { TableStorage } from "./storage.js";

export const parquetStorage: TableStorage = {
  ...readPlanner,
  write: defaultPlanner,
  decode: (manifest, target, path, file) => decodeFile(manifest, tableOf(target, path), file),
  openTables,
};
