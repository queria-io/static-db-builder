// Entry of static-db-builder/client: the client, and Parquet tables declared in code.
export {
  type Client,
  createClient,
  httpFiles,
  loadManifest,
  type Manifest,
  type Transport,
} from "./core/client.js";
export { readPlanner, type Planner } from "./plugins/search/parquet/planner/plan.js";
export {
  createTableClient,
  type TableClient,
  type TableClientConfig,
} from "./plugins/search/parquet/table-client.js";
