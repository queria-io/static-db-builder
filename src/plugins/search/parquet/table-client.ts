import { bindClient, type Client, type ClientConfig } from "../../../core/client.js";
import type { LogicalSchema, Row } from "../../../core/logical.js";
import { parquetEngine } from "./engine.js";
import { readPlanner, type Planner, type Tables } from "./planner/plan.js";
import type { open } from "./planner/reader.js";
import type { Transport } from "../../../core/transport.js";

type Bindable = { bind(...args: never[]): unknown };
type Runnable = { client(...args: never[]): unknown };
export type TableClientConfig<I, A, C> = ClientConfig<I, C> & {
  auxiliary?: A;
  planner?: Planner;
  reader?: typeof open;
};
export type TableClient<I, A extends Tables, C> = Client<I, C> & {
  [K in keyof A]: A[K] extends { kind: "plain" }
    ? A[K] extends { logical: infer S extends LogicalSchema }
      ? { all(): Promise<Row<S>[]> }
      : { all<T = unknown>(): Promise<T[]> }
    : { get<T = unknown>(key: string): Promise<T[]> };
};

/** Lower-level Parquet table declarations and custom reader tests, without parquet(). */
export async function createTableClient<
  const I extends Record<string, Bindable>,
  A extends Tables = {},
  C extends Record<string, Runnable> = {},
>(
  { auxiliary, planner, reader, ...config }: TableClientConfig<I, A, C>,
  io: Transport,
): Promise<TableClient<I, A, C>> {
  const engine = parquetEngine({ auxiliary, planner: { ...readPlanner, ...planner }, reader });
  return (await bindClient(config, io, engine)) as TableClient<I, A, C>;
}
