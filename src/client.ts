import {
  bindClient,
  type Client,
  type ClientConfig,
  type Compose,
  type Engine,
} from "./client-core.js";
import { openTables } from "./parquet-client.js";
import { readPlanner } from "./planner/plan.js";
import type { Transport } from "./planner/transport.js";
import type { Tables } from "./search.js";
export {
  createClient,
  httpFiles,
  loadManifest,
  type Manifest,
  type Transport,
} from "./client-core.js";
export { readPlanner, type Planner } from "./planner/plan.js";

/** Lower-level table declarations and custom reader tests, without engine groups. */
export async function createTableClient<
  I extends Record<string, Engine>,
  A extends Tables = {},
  C extends Record<string, Compose> = {},
>(config: ClientConfig<I, A, C>, io: Transport): Promise<Client<I, A, C>> {
  return bindClient({ ...config, planner: { ...readPlanner, ...config.planner } }, io, openTables);
}
