export * from "./plugins/parquet/planner/plan.js";
export { workersAssets, r2, type TargetPlugin } from "./core/target.js";
export type { Match, Index } from "./plugins/parquet/access.js";
export { exact } from "./plugins/parquet/exact.js";
export {
  fullText,
  type TextCandidates,
  type TextMatch,
  type TextOperations,
} from "./plugins/parquet/full-text.js";
export { exactThenText } from "./plugins/parquet/exact-then-text.js";
export { prefix, all, lookup } from "./plugins/parquet/prefix.js";
export {
  table,
  integer,
  text,
  bigint,
  boolean,
  real,
  date,
  timestamp,
  list,
  nullable,
  type LogicalSchema,
  type LogicalColumn,
  type InferRow,
  type Column,
  type Table,
} from "./core/logical.js";
