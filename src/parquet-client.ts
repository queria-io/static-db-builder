import { copyRow } from "./copy.js";
import { contracts, verifyContracts } from "./contracts.js";
import { assertReadable } from "./target.js";
export type { Transport } from "./planner/transport.js";
import { connect } from "./planner/table-transport.js";
import { resolveClient, type ClientTarget, type Transport } from "./planner/transport.js";
import { plan, schemas, compareLayout, type Planner } from "./planner/plan.js";
import type { open, Tables, Index } from "./search.js";
import { openWith, type Read } from "./planner/reader.js";

export type Binding = Index & {
  features?: Parameters<typeof openWith>[0] & { preloadDirectory?: Parameters<typeof connect>[2] };
  bind(index: ReturnType<typeof open>, name: string, read: Read, stream: Read): unknown;
};
type Compose = { client(db: ReturnType<typeof open>, read: Read, stream: Read): unknown };
export async function openTables(
  config: {
    indexes: Record<string, Binding>;
    auxiliary?: Tables;
    queries?: Record<string, Compose>;
    destination: ClientTarget;
    planner?: Planner;
    reader?: typeof open;
  },
  io: Transport,
) {
  const { indexes, auxiliary, queries } = config;
  const { destination, io: pinned, hints, revision } = await resolveClient(config.destination, io);
  const planner = { plan, schemas, verify: compareLayout, ...config.planner };
  const tables = planner.plan(indexes, auxiliary);
  const features: NonNullable<Binding["features"]> = Object.assign(
    {},
    ...Object.values(indexes).map((index) => index.features),
  );
  const { manifest, read, stream, range, directoryFiles } = await connect(
    destination,
    pinned,
    features.preloadDirectory,
    Object.keys(tables).filter(
      (name) =>
        tables[name].kind === "sorted" &&
        (pinned.manifest ? pinned.manifest.directories?.[name] : hints?.has(name)),
    ),
  );
  assertReadable(destination, manifest);
  planner.verify(tables, manifest, destination);
  verifyContracts(planner.schemas(tables, contracts(indexes, auxiliary)), manifest);
  if (revision && manifest.revision !== revision) throw Error("current revision mismatch");
  if (hints) {
    const actual = Object.keys(manifest.directories ?? {});
    if (actual.length !== hints.size || actual.some((name) => !hints.has(name))) {
      console.warn("SDB: prefixPreload differs from manifest. Using manifest. Check current.json.");
    }
  }
  const reader = config.reader ?? planner.open;

  const db = reader
    ? reader(manifest, destination, range, directoryFiles)
    : openWith(features, manifest, destination, range, directoryFiles);
  const result: Record<string, unknown> = Object.create(null);
  for (const [name, index] of Object.entries(indexes)) {
    result[name] = index.bind(db, name, read, stream);
  }
  for (const [name, t] of Object.entries(auxiliary ?? {})) {
    if (Object.hasOwn(result, name)) throw Error("duplicate client member " + name);
    result[name] =
      t.kind === "plain"
        ? { all: async () => (await db.all(read, name)).map(copyRow) }
        : { get: async (key: string) => (await db.get(read, name, key)).map(copyRow) };
  }
  for (const [name, run] of Object.entries(queries ?? {})) {
    if (Object.hasOwn(result, name)) throw Error("duplicate client member " + name);
    result[name] = run.client(db, read, stream);
  }
  if (typeof result.then === "function") throw Error("reserved client name then");
  return { result, manifest, pinned, destination };
}
