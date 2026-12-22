import { splitIndexes, type AssetEngine } from "./engine.js";
import type { openTables, Binding } from "./parquet-client.js";
import type { open, Tables } from "./search.js";
import type { Read } from "./planner/reader.js";
import type { LogicalSchema, Row } from "./logical.js";
export type { Transport } from "./planner/transport.js";
import type { ClientTarget, Transport } from "./planner/transport.js";
export type Engine = (Binding & { openTables?: typeof openTables }) | AssetEngine;
export type Compose = { client(db: ReturnType<typeof open>, read: Read, stream: Read): unknown };
type Bound<F extends Compose> = ReturnType<F["client"]>;
export type Client<
  I extends Record<string, Engine>,
  A extends Tables,
  C extends Record<string, Compose>,
> = {
  [K in keyof I]: I[K] extends AssetEngine<infer R>
    ? R
    : I[K] extends Binding
      ? ReturnType<I[K]["bind"]>
      : never;
} & { [K in keyof C]: Bound<C[K]> } & {
  [K in keyof A]: A[K] extends { kind: "plain" }
    ? A[K] extends { logical: infer S extends LogicalSchema }
      ? { all(): Promise<Row<S>[]> }
      : { all<T = unknown>(): Promise<T[]> }
    : { get<T = unknown>(key: string): Promise<T[]> };
};
import type { Planner } from "./planner/plan.js";
export { loadManifest, type Manifest } from "./planner/transport.js";
export type ClientConfig<I, A, C> = {
  indexes: I;
  auxiliary?: A;
  queries?: C;
  destination: ClientTarget;
  planner?: Planner;
  reader?: typeof open;
};
export async function createClient<
  I extends Record<string, (Binding & { openTables: typeof openTables }) | AssetEngine>,
  A extends Tables = {},
  C extends Record<string, Compose> = {},
>(config: ClientConfig<I, A, C>, io: Transport): Promise<Client<I, A, C>> {
  return bindClient(config, io);
}

export async function bindClient<
  I extends Record<string, Engine>,
  A extends Tables,
  C extends Record<string, Compose>,
>(
  config: ClientConfig<I, A, C>,
  io: Transport,
  fallback?: typeof openTables,
): Promise<Client<I, A, C>> {
  const { tables, assets } = splitIndexes<Binding & { openTables?: typeof openTables }>(
    config.indexes,
  );
  const runtime = Object.values(tables).find((t) => t.openTables)?.openTables ?? fallback;
  const hasTables = Object.keys(tables).length || config.auxiliary || config.queries;
  if (!runtime && hasTables)
    throw Error("Declare table indexes with a search plugin, such as parquet(table, indexes)");
  const state =
    hasTables && runtime ? await runtime({ ...config, indexes: tables }, io) : undefined;
  const native = Object.values(assets)[0];
  if (native)
    return (await native.openAssets(assets, config.destination, io, state)) as Client<I, A, C>;
  if (!state) throw Error("missing indexes");
  return state.result as Client<I, A, C>;
}

/** Read index files over HTTP. Pass a binding's fetch to read Workers static assets. */
export function httpFiles(
  base: string | URL = "/",
  fetcher: (url: string) => Promise<Response> = (url) => fetch(url),
) {
  const root = String(base).replace(/\/?$/, "/");
  return async (path: string) => {
    const response = await fetcher(root + path);
    if (response.status === 404) return null;
    if (!response.ok) throw Error(response.status + " " + path);
    return response.arrayBuffer();
  };
}
