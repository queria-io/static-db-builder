// Entry of static-db-builder/client: the client, and Parquet tables declared in code.
export {
  type Client,
  createClient,
  httpFiles,
  httpRange,
  loadManifest,
  type Manifest,
  type Transport,
} from "./core/client.js";
export { readPlanner, type Planner } from "./plugins/engine/parquet/planner/plan.js";
export {
  createTableClient,
  type TableClient,
  type TableClientConfig,
} from "./plugins/engine/parquet/table-client.js";
