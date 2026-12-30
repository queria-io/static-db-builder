import { invalid } from "../../../../core/errors.js";
import { decodeRows } from "./values.js";
import { directory, matches, validate, type Directory, type DirectoryFiles, type Remember } from "./directory.js";
import type { Columns } from "./schema.js";
import { location, checkHost, type Destination } from "../../../../core/host.js";
import { decodeEmpty } from "../../../../core/empty.js";
import { bucketTransform, hash, size } from "./layout.js";
import { identifier } from "../../../../core/names.js";
import type { Read, RangeRead } from "../../../../core/read.js";
import type { RangeIndex } from "./ranges.js";
export type { Read, RangeRead };
export type Partition =
  | { kind: "sorted"; key: string }
  | { kind: "hash"; key: string; buckets: number }
  | {
      kind: "filtered";
      group: string;
      column: string;
      nullBucket?: boolean;
      blankValues?: true;
      buckets: number;
    }
  | { kind: "plain" };
export const filteredTable = (name: string) =>
  name.endsWith(".rare") ? name.slice(0, -5) + ".hot" : name + ".hot";
export type Layout = {
  postingRows?: Record<string, number>;
  directories?: Record<string, Directory>;
  bounds?: Record<string, { min: string; max: string }[]>;
  zstd?: Record<string, { defaultLevel: number; level: number }>;
  allocation?: Record<string, number>;
  filtered?: Record<string, Record<string, number>>;
  /** Files that a table does not have. See empty.ts. The key of a filtered table is name/group. */
  empty?: Record<string, string>;

  logical?: Record<string, import("../../../../core/logical.js").LogicalSchema>;
  columns?: Columns;
  version: string;
  large?: Record<string, Record<string, number>>;
  /** By table and number of the partition. */
  ranges?: Record<string, Record<string, RangeIndex>>;
  tables: Record<string, Partition & { hash?: string; filterBy?: string }>;
};

type Part = Layout["tables"][string] & { path: string };
type Parts = Map<string, Part>;
type Features = { sorted?: typeof sortedReader; filtered?: typeof filteredReader };

export function open(
  layout: Layout,
  destination: Destination,
  range?: RangeRead,
  load?: DirectoryFiles,
  remember?: Remember,
) {
  const features = { sorted: sortedReader, filtered: filteredReader };
  return openWith(features, layout, destination, range, load, remember);
}
export function openWith(
  features: Features,
  layout: Layout,
  destination: Destination,
  range?: RangeRead,
  load?: DirectoryFiles,
  remember?: Remember,
) {
  if (
    !layout.version ||
    ("version" in destination.pin && destination.pin.version !== layout.version) ||
    !Object.keys(layout.tables).length
  )
    throw Error("invalid index version or layout");
  if (layout.ranges && !checkHost(destination.host).range)
    throw Error("the host does not support range reads");
  const suffix = ".parquet";
  const tables = new Map(
    Object.entries(layout.tables).map(([name, t]) => {
      if (t.kind === "hash") {
        identifier(t.key);
        size(t.buckets);
        if (t.hash !== bucketTransform(t.buckets)) throw Error("unknown hash");
      } else if (t.kind === "sorted") {
        identifier(t.key);
      } else if (t.kind === "filtered") {
        identifier(t.group);
        identifier(t.column);
        size(t.buckets);
        if (t.hash !== bucketTransform(t.buckets)) throw Error("unknown filtered hash");
      } else if (t.kind !== "plain") throw Error("unknown partition");
      return [name, { ...t, path: location(destination, name) }] as const;
    }),
  );
  for (const name of Object.keys(layout.filtered ?? {})) {
    if (!tables.get(name)?.filterBy) throw Error("unknown filter table " + name);
  }
  for (const [name, t] of tables) {
    if (!t.filterBy) continue;
    identifier(t.filterBy);
    const sub = tables.get(filteredTable(name));
    const routes = layout.filtered?.[name];
    if (t.kind !== "hash" || sub?.kind !== "filtered" || sub.column !== t.filterBy || !routes)
      throw Error("invalid filter layout " + name);
    const groups = Object.values(routes);
    if (
      new Set(groups).size !== groups.length ||
      groups.some((n) => !Number.isSafeInteger(n) || n < 1) ||
      Object.keys(routes).some((key) => Object.hasOwn(layout.large?.[name] ?? {}, key))
    )
      throw Error("invalid filter group");
  }
  for (const [name, parts] of Object.entries(layout.large ?? {})) {
    const t = tables.get(name);
    if (t?.kind !== "hash" || layout.ranges?.[name]) throw Error("invalid dedicated table");
    const ids = Object.values(parts);
    if (
      new Set(ids).size !== ids.length ||
      ids.some((i) => !Number.isSafeInteger(i) || i < t.buckets)
    )
      throw Error("invalid dedicated partition");
  }
  const filesOf = new Map<string, (i: number) => boolean>();
  for (const [key, encoded] of Object.entries(layout.empty ?? {})) {
    const [name, group, ...rest] = key.split("/");
    const t = tables.get(name);
    if (rest.length || (group === undefined ? t?.kind !== "hash" : t?.kind !== "filtered"))
      throw Error("invalid list of empty files " + key);
    filesOf.set(key, decodeEmpty(encoded, filesIn(t as Part)));
  }
  const isEmpty: IsEmpty = (key, i) => filesOf.get(key)?.(i) ?? false;
  const filtered = features.filtered?.(tables, suffix, isEmpty);
  const sorted = features.sorted?.(tables, suffix, layout, destination, range, load, remember);
  function unavailable(): never {
    throw Error("undeclared table operation");
  }
  function acceptFilter(row: unknown, column: string, values: ReadonlySet<string>) {
    const value = (row as Record<string, unknown>)[column];
    return value != null && values.has(String(value));
  }
  /** The keys to look up when only some of them are needed: those in the files with most keys. */
  function within(name: string, keys: readonly string[], maxFiles: number) {
    const t = tables.get(name);
    if (t?.kind !== "hash") throw Error("expected hash table " + name);
    const files = new Map<number, string[]>();
    for (const key of new Set(keys)) {
      const file = layout.large?.[name]?.[key] ?? hash(key, t.buckets);
      const group = files.get(file);
      if (group) group.push(key);
      else files.set(file, [key]);
    }
    if (files.size <= maxFiles) return keys;
    return [...files]
      .sort(([x, a], [y, b]) => b.length - a.length || x - y)
      .slice(0, maxFiles)
      .flatMap(([, group]) => group);
  }
  async function getMany<T>(
    read: Read,
    name: string,
    keys: readonly string[],
    filters?: ReadonlySet<string>,
  ) {
    const t = tables.get(name);
    if (t?.kind !== "hash") throw Error("expected hash table " + name);
    const kind = layout.logical?.[name]?.[t.key]?.kind;
    const numeric = kind === "integer" || kind === "bigint";
    const wanted = new Set(keys);
    const parts = new Map<number, string[]>();
    const selected: Promise<T[]>[] = [];
    for (const key of wanted) {
      const groupId = layout.filtered?.[name]?.[key];
      if (typeof groupId === "number") {
        if (!filtered) unavailable();
        selected.push(...filtered.groups<T>(read, filteredTable(name), groupId, filters));
        continue;
      }
      const file = layout.large?.[name]?.[key];
      const bucket = typeof file === "number" ? file : hash(numeric ? BigInt(key) : key, t.buckets);
      if (typeof file !== "number" && isEmpty(name, bucket)) continue;
      const group = parts.get(bucket);
      if (group) group.push(key);
      else parts.set(bucket, [key]);
    }
    const ranges = layout.ranges?.[name];
    const rows = await Promise.all([
      ...selected,
      ...[...parts].map(async ([part, group]) => {
        const path = t.path + "/" + part + suffix;
        if (!ranges) return read<T>(path);
        const index = ranges[part];
        if (!index) throw Error("missing ranges of " + path);
        const fetchRange = read.range ?? range;
        if (!fetchRange) throw invalid("missing range reader for " + name);
        const { readGroups } = await import("./ranges.js");
        return decodeRows(
          await readGroups<T>(index, group, path, fetchRange, layout.columns?.[name], numeric),
          layout.logical?.[name],
          name,
        );
      }),
    ]);
    return rows.flat().filter((row) => {
      const v = (row as Record<string, unknown>)[t.key];
      if (numeric ? typeof v !== "number" && typeof v !== "bigint" : typeof v !== "string")
        throw Error("missing key " + t.key);
      return (
        wanted.has(String(v)) && (!filters || !t.filterBy || acceptFilter(row, t.filterBy, filters))
      );
    }) as T[];
  }
  return {
    startsWith: sorted?.startsWith ?? unavailable,
    all<T>(read: Read, name: string) {
      const t = tables.get(name);
      if (!t) return Promise.resolve([] as T[]);
      if (t.kind !== "plain") throw Error("expected plain table " + name);
      return read<T>(t.path + suffix);
    },
    getMany,
    within,
    postingRows(name: string) {
      const rows = layout.postingRows?.[name];
      if (!rows || !Number.isSafeInteger(rows) || rows < 1)
        throw Error("invalid batch size for " + name);
      return rows;
    },
    /** Whether the rows of a key are split by filter value, so that reading them all is large. */
    split(name: string, key: string) {
      return typeof layout.filtered?.[name]?.[key] === "number";
    },
    async posting<T extends { g: string }>(read: Read, name: string, key: string, file: number) {
      const t = tables.get(name);
      if (t?.kind !== "hash" || !Number.isSafeInteger(file) || file < t.buckets)
        throw Error("invalid posting file");
      const rows = await read<T>(t.path + "/" + file + suffix);
      if (rows.some((row) => row.g !== key)) throw Error("unexpected posting key");
      return rows;
    },
    get<T>(read: Read, name: string, key: string, filters?: ReadonlySet<string>) {
      return getMany<T>(read, name, [key], filters);
    },
    groups: filtered?.groups ?? unavailable,
    group: filtered?.group ?? unavailable,
    bucket: filtered?.bucket ?? unavailable,
    filterValue: filtered?.filterValue ?? unavailable,
  };
}
export function sortedReader(
  tables: Parts,
  suffix: string,
  layout: Layout,
  destination: Destination,
  range?: RangeRead,
  load?: DirectoryFiles,
  remember?: Remember,
) {
  const indexes = new Map<string, ReturnType<typeof directory>>();
  for (const [name, t] of tables)
    if (t.kind === "sorted") {
      identifier(t.key);
      const info = layout.directories?.[name];
      if (info)
        indexes.set(
          name,
          directory(info, destination, name, layout.allocation?.[name]!, layout.version, load, remember),
        );
      else validate(layout.bounds?.[name]!, layout.allocation?.[name]!);
    }
  return {
    async startsWith<T>(read: Read, name: string, prefix: string): Promise<T[]> {
      const t = tables.get(name);
      if (t?.kind !== "sorted") throw Error("expected sorted table " + name);
      if (!prefix) return [];
      const lookup = indexes.get(name);
      const ids = lookup
        ? await lookup(read.range ?? range, prefix)
        : layout.bounds![name].flatMap((b, i) => (matches(b, prefix) ? [i] : []));
      const files = ids.map((i) => read<T>(t.path + "/" + i + suffix));
      return (await Promise.all(files)).flat().filter((row) => {
        const value = (row as Record<string, unknown>)[t.key];
        if (typeof value !== "string") throw Error("missing prefix key " + t.key);
        return value.startsWith(prefix);
      });
    },
  };
}
type IsEmpty = (key: string, file: number) => boolean;
/** Files of a hash table, or of one group of a filtered table. */
export const filesIn = (t: Partition) =>
  t.kind === "hash" ? t.buckets : t.kind === "filtered" ? t.buckets + Number(!!t.nullBucket) : 1;

export function filteredReader(
  tables: Parts,
  suffix: string,
  isEmpty: IsEmpty = () => false,
) {
  function readPart<T>(read: Read, name: string, group: number, bucket: number): Promise<T[]> {
    if (isEmpty(name + "/" + group, bucket)) return Promise.resolve([]);
    return read<T>(filteredPart(name).path + "/" + group + "/" + bucket + suffix);
  }
  function filteredPart(name: string) {
    const t = tables.get(name);
    if (t?.kind !== "filtered") throw Error("expected filtered table " + name);
    return t;
  }
  function partition(code: string, t: ReturnType<typeof filteredPart>) {
    if (typeof code !== "string" || (!t.blankValues && !code.trim()))
      throw Error("empty filter value");
    return hash(code, t.buckets);
  }
  function groups<T>(read: Read, name: string, group: number, codes?: ReadonlySet<string>) {
    const t = filteredPart(name);
    const ids = codes
      ? new Set([...codes].map((c) => partition(c, t)))
      : Array.from({ length: t.buckets + Number(!!t.nullBucket) }, (_, i) => i);
    return Array.from(ids, (i) => groupFile<T>(read, name, group, i));
  }
  function groupFile<T>(read: Read, name: string, group: number, bucket: number) {
    const t = filteredPart(name);
    if (
      !Number.isSafeInteger(group) ||
      group < 0 ||
      !Number.isSafeInteger(bucket) ||
      bucket < 0 ||
      bucket >= t.buckets + Number(!!t.nullBucket)
    )
      throw Error("invalid partition");
    return readPart<T>(read, name, group, bucket);
  }
  return {
    groups,
    group: groupFile,
    bucket(name: string, code: string) {
      const t = filteredPart(name);
      return partition(code, t);
    },
    async filterValue<T>(read: Read, name: string, group: number, code: string) {
      const t = filteredPart(name);
      if (!Number.isSafeInteger(group) || group < 0) throw Error("invalid group");
      return readPart<T>(read, name, group, partition(code, t));
    },
  };
}
