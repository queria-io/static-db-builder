import { SdbError } from "../../../../core/errors.js";
import { bucketTransform } from "./layout.js";
import type { Index, Access } from "../access.js";
import type { Destination } from "../../../../core/host.js";
import { filteredTable, open, type Layout, type Partition, type Read } from "./reader.js";
export { hash } from "./layout.js";

export type Tables = Record<
  string,
  (
    | Partition
    | { kind: "hash"; key: string; buckets: "auto" }
    | (Omit<Extract<Partition, { kind: "filtered" }>, "buckets"> & { buckets: "auto" })
  ) & {
    order: readonly string[];
    logical?: import("../../../../core/logical.js").LogicalSchema;
    optional?: boolean;
    /** Related keys read together. Size this derived table independently of the source. */
    batchSize?: number;
    /** See list in Access. */
    list?: string;
    postings?: { dictionary: string; rows: number | "auto" };
    /** See balanced in Access. */
    balanced?: true;
    secondary?: boolean;
    unfiltered?: { table: string; column: string; max: number };
    blankValues?: true;
    filterBy?: string;
  }
>;
function autoCount(name: string, resolve?: (name: string) => number) {
  if (!resolve) throw Error("build or open the manifest before resolving " + name);
  return resolve(name);
}
export function layoutOf(
  tables: Tables,
  version: string,
  destination: Destination,
  resolveCount?: (name: string) => number,
): Layout {
  return {
    ...(Object.values(tables).some((t) => t.filterBy)
      ? {
          filtered: Object.fromEntries(
            Object.entries(tables)
              .filter(([, t]) => t.filterBy)
              .map(([n]) => [n, {}]),
          ),
        }
      : {}),
    version,
    tables: Object.fromEntries(
      Object.entries(tables).map(
        ([
          name,
          {
            order: _order,
            optional: _optional,
            batchSize: _batch,
            list: _list,
            postings: _postings,
            balanced: _balanced,
            secondary: _secondary,
            unfiltered: _unfiltered,
            ...t
          },
        ]) => {
          if (t.kind === "plain" || t.kind === "sorted") return [name, t];
          const buckets = t.buckets === "auto" ? autoCount(name, resolveCount) : t.buckets;
          const hash = bucketTransform(buckets);
          return [name, { ...t, buckets, hash }];
        },
      ),
    ),
  };
}
export function verifyLayout(
  tables: Tables,
  actual: Layout & { columns?: Record<string, readonly (readonly string[])[]> },
  destination: Destination,
  expectedColumns?: Record<string, readonly (readonly string[])[]>,
) {
  open(actual, destination);
  return compareLayout(tables, actual, destination, expectedColumns);
}
export function compareLayout(
  tables: Tables,
  actual: Layout,
  destination: Destination,
  expectedColumns?: Record<string, readonly (readonly string[])[]>,
) {
  const expected = layoutOf(tables, actual.version, destination, (name) => {
    const table = actual.tables[name];
    if (!table && tables[name].optional) return 1;
    if (table?.kind !== "hash" && table?.kind !== "filtered")
      throw new SdbError("SDB_INCOMPATIBLE_INDEX", "incompatible index " + name);
    return table.buckets;
  });
  for (const [name, table] of Object.entries(expected.tables)) {
    const found = actual.tables[name];
    if (!found && tables[name].optional) continue;
    if (
      expectedColumns &&
      (!expectedColumns[name] ||
        JSON.stringify(expectedColumns[name]) !== JSON.stringify(actual.columns?.[name]))
    )
      throw new SdbError("SDB_INCOMPATIBLE_INDEX", "incompatible columns " + name);
    if (!found || Object.entries(table).some(([k, v]) => Reflect.get(found, k) !== v))
      throw new SdbError("SDB_INCOMPATIBLE_INDEX", "incompatible index " + name);
  }
  return actual.version;
}

export { open, type Read, type Destination };
export function physical(a: Access): Tables[string] {
  if (a.by === "all") return { kind: "plain", order: a.order };
  if (a.by === "prefix") return { kind: "sorted", key: a.key, order: a.order };
  const { key, rows, filterBy, unfiltered, blankValues } = a;
  const batchSize = filterBy ? 1 : a.keysPerQuery;
  const hints = {
    ...(batchSize ? { batchSize } : {}),
    ...(a.postings ? { postings: a.postings } : {}),
    ...(a.list ? { list: a.list } : {}),
    ...(a.balanced ? { balanced: a.balanced } : {}),
    ...(filterBy ? { filterBy, unfiltered, ...(blankValues ? { blankValues } : {}) } : {}),
  };
  const order = a.stable ? [...a.order, "row_number() over ()"] : a.order;
  if (rows !== undefined)
    return { kind: "hash", key, order, ...hints, buckets: buckets(a.distinct ? rows / 8 : rows) };
  return { kind: "hash", key, order, buckets: "auto", ...hints };
}
export function automatic(tables: Tables) {
  return Object.values(tables).some(
    (t) => t.kind === "sorted" || ("buckets" in t && t.buckets === "auto"),
  );
}
export function plan(indexes: Record<string, Index>, other: Tables = {}) {
  const tables: Tables = Object.fromEntries(
    Object.entries(other).map(([k, { logical, ...t }]) => [k, t]),
  );
  for (const [key, index] of Object.entries(indexes))
    for (const [name, table] of Object.entries(index.tables(key))) {
      if (Object.hasOwn(tables, name)) throw Error("duplicate table " + name);
      const t = physical(table);
      tables[name] = t;
      if (t.filterBy) {
        const sub = filteredTable(name);
        if (Object.hasOwn(tables, sub)) throw Error("duplicate table " + sub);
        tables[sub] = {
          kind: "filtered",
          column: t.filterBy,
          group: "__sdb_group",
          nullBucket: true,
          ...(t.blankValues ? { blankValues: true } : {}),
          buckets: "auto",
          order: t.order,
        };
      }
    }
  return tables;
}
export function buckets(rows: number) {
  if (!Number.isFinite(rows) || rows < 0) throw Error("invalid row estimate");
  return 2 ** Math.ceil(Math.log2(Math.max(1, rows / 1024)));
}

// Physical partitions of a logical table must decode to the same row type.
export function schemas(
  tables: Tables,
  logical: Record<string, import("../../../../core/logical.js").LogicalSchema>,
) {
  const result = { ...logical };
  for (const [name, table] of Object.entries(tables)) {
    if (table.filterBy && logical[name]) result[filteredTable(name)] = logical[name];
  }
  return result;
}

// Shared by build and read configurations. No writer import at runtime.
export const readPlanner = { plan, schemas, verify: verifyLayout, open };
export type Planner = Partial<typeof readPlanner>;
