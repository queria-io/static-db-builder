// Entry of static-db-builder: the column types that generated files and plugins use.
export type { HostPlugin } from "./core/host.js";
export {
  table,
  integer,
  text,
  bigint,
  boolean,
  real,
  date,
  timestamp,
  bytes,
  list,
  struct,
  nullable,
  type LogicalSchema,
  type LogicalColumn,
  type InferRow,
  type Column,
  type Table,
} from "./core/logical.js";
