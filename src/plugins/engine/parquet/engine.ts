import { copyRow } from "../../../core/copy.js";
import { contracts, verifyContracts } from "./contracts.js";
import type { Engine, OpenContext } from "../../../core/engine.js";
import { assertReadable } from "../../../core/host.js";
import { connect } from "./planner/table-transport.js";
import { plan, schemas, compareLayout, type Planner } from "./planner/plan.js";
import type { Tables } from "./planner/plan.js";
import type { Index } from "./access.js";
import { open, openWith, type Layout, type Read } from "./planner/reader.js";

export type Binding = Index & {
  features?: Parameters<typeof openWith>[0] & { preloadDirectory?: Parameters<typeof connect>[2] };
  bind(index: ReturnType<typeof open>, name: string, read: Read, stream: Read): unknown;
};
type Compose = { client(db: ReturnType<typeof open>, read: Read, stream: Read): unknown };
type Options = { auxiliary?: Tables; planner?: Planner; reader?: typeof open };

async function openTables(
  indexes: Record<string, Binding>,
  context: OpenContext,
  queries: Record<string, Compose>,
  { auxiliary, planner: custom, reader: chosen }: Options,
) {
  const { destination, metadata, preload, ready } = context;
  const planner = { plan, schemas, verify: compareLayout, ...custom };
  const tables = planner.plan(indexes, auxiliary);
  const features: NonNullable<Binding["features"]> = Object.assign(
    {},
    ...Object.values(indexes).map((index) => index.features),
  );
  const own = (path: string) => path.slice(destination.path.length + 1);
  const { files, range, remember, shared } = context;
  const known = ready ? ((await metadata) as Layout) : undefined;
  const connection = await connect(
    destination,
    {
      layout: metadata as Promise<Layout>,
      files: (path) => files(own(path)),
      range: range && ((path, offset, length) => range(own(path), offset, length)),
    },
    features.preloadDirectory,
    Object.keys(tables).filter(
      (name) =>
        tables[name].kind === "sorted" &&
        // Clients that share memory read a page only when a search needs it.
        (known ? !shared && known.directories?.[name] : preload?.has(name)),
    ),
  );
  const { layout, read, stream, directoryFiles } = connection;
  assertReadable(destination, layout);
  planner.verify(tables, layout, destination);
  verifyContracts(planner.schemas(tables, contracts(indexes, auxiliary)), layout);
  if (preload) {
    const actual = Object.keys(layout.directories ?? {});
    if (actual.length !== preload.size || actual.some((name) => !preload.has(name)))
      console.warn("SDB: preload differs from manifest. Using manifest. Check current.json.");
  }
  const reader = chosen ?? planner.open;
  const keep = <T>(path: string, load: () => Promise<T>) => remember(own(path), load);
  const db = reader
    ? reader(layout, destination, connection.range, directoryFiles, keep)
    : openWith(features, layout, destination, connection.range, directoryFiles, keep);

  const members: Record<string, unknown> = Object.create(null);
  for (const [name, index] of Object.entries(indexes))
    members[name] = index.bind(db, name, read, stream);
  const extra: Record<string, unknown> = Object.create(null);
  for (const [name, t] of Object.entries(auxiliary ?? {}))
    extra[name] =
      t.kind === "plain"
        ? { all: async () => (await db.all(read, name)).map(copyRow) }
        : { get: async (key: string) => (await db.get(read, name, key)).map(copyRow) };
  for (const [name, run] of Object.entries(queries)) {
    if (Object.hasOwn(extra, name)) throw Error("duplicate client member " + name);
    extra[name] = run.client(db, read, stream);
  }
  return { indexes: members, queries: extra };
}

/** Options are for callers that declare Parquet tables themselves. */
export const parquetEngine = (options: Options = {}): Engine => ({
  name: "parquet",
  format: 2,
  open: (indexes, context, queries) => openTables(indexes, context, queries, options),
});
/** The engine of every parquet() declaration. */
export const engine = parquetEngine();
