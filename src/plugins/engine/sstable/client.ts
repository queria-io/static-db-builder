import { SdbError, checkKey, invalid, parseFile, withoutOptions, type KeyKind } from "../../../core/errors.js";
import { decompress } from "../../../core/zstd.js";
import { separate, type SeparateFiles, type SeparateOutput } from "../../../core/engine.js";
import {
  columnName,
  schemaKey,
  type Column,
  type LogicalSchema,
  type Row,
  type Table,
  type Value,
} from "../../../core/logical.js";
import { decode } from "../../../core/json-row.js";
import { writeTable } from "#sdb-sstable-build";
import { grouped, RecentBlocks, RecentPages, spanOf, type Part, type Rows } from "./blocks.js";

const engine = separate("sstable", 2);

type Key = string | number | bigint;
type KeyColumn<S extends LogicalSchema> = {
  [K in keyof S & string]: S[K]["kind"] extends KeyKind ? Column<S, K> : never;
}[keyof S & string];
type Search<S extends LogicalSchema, C> =
  C extends Column<S, infer K>
    ? {
        (key: NonNullable<Value<S[K]>>): Promise<Row<S>[]>;
        /** Rows of several values. Blocks close to each other are read together. */
        many(keys: readonly NonNullable<Value<S[K]>>[]): Promise<Row<S>[]>;
      }
    : never;

/** The first key and the length of each block, in file order. */
export type BlockIndex = { keys: (string | number)[]; lengths: number[] };
/**
 * index.zst lists the blocks of a small table. For a large one, the list is split into pages at the
 * end of data.sst, and index.zst lists the pages. blocks then holds the offset of the first block of
 * each page, and the offset where the pages start.
 */
export type RootIndex = BlockIndex & { blocks?: number[] };

/** A block index with offsets in data.sst. */
type Directory = { keys: BlockIndex["keys"]; offsets: number[] };
type Root = Directory & { blocks?: number[] };

const directory = ({ keys, lengths }: BlockIndex, from: number): Directory => {
  const offsets = [from];
  for (const length of lengths) offsets.push(offsets.at(-1)! + length);
  return { keys, offsets };
};

/** Code point order, as in DuckDB. JavaScript compares UTF-16 units. */
const unit = (c: number) => (c >= 0xe000 ? c - 0x800 : c >= 0xd800 ? c + 0x2000 : c);
function compareText(a: string, b: string) {
  const end = Math.min(a.length, b.length);
  for (let i = 0; i < end; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y) return unit(x) - unit(y);
  }
  return a.length - b.length;
}

function comparator(kind: KeyKind): (stored: Key, key: Key) => number {
  if (kind === "text") return (stored, key) => compareText(stored as string, key as string);
  if (kind === "integer") return (stored, key) => (stored as number) - (key as number);
  return (stored, key) => {
    const value = BigInt(stored);
    return value < (key as bigint) ? -1 : Number(value > (key as bigint));
  };
}

const keyKinds: readonly string[] = ["text", "integer", "bigint"] satisfies KeyKind[];

const textOf = (data: Uint8Array) =>
  new TextDecoder("utf-8", { fatal: true }).decode(decompress(data));
const parse = (data: Uint8Array): unknown => JSON.parse(textOf(data));

function open(
  logical: LogicalSchema,
  name: string,
  id: string,
  { files, range, remember }: SeparateFiles,
  recent: RecentBlocks,
  file: string,
) {
  if (!range)
    throw invalid("The sstable engine reads parts of a file. Pass range to createClient");
  const kind = logical[name].kind as KeyKind;
  const columns = Object.entries(logical);
  const position = columns.findIndex(([column]) => column === name);
  const compare = comparator(kind);

  const path = id + "/data.sst";

  async function load(): Promise<Root> {
    const data = await files(id + "/index.zst");
    if (!data) throw new SdbError("SDB_MISSING_FILE", "Missing sstable index " + id);
    const root = (await parseFile(id + "/index.zst", () =>
      parse(new Uint8Array(data)),
    )) as RootIndex;
    return { ...directory(root, root.blocks?.at(-1) ?? 0), blocks: root.blocks };
  }

  /** Count keys below the target, including equal keys for an upper bound. */
  function count(keys: BlockIndex["keys"] | Rows, key: Key, equal: boolean) {
    let lo = 0;
    let hi = keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const entry = keys[mid];
      const order = compare(Array.isArray(entry) ? entry[position] as Key : entry, key);
      if (order < 0 || (equal && order === 0)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** The entries that can hold the key. */
  function entries({ keys }: Directory, key: Key) {
    // Rows of one key can start in the entry before the first one that begins with the key.
    const start = Math.max(0, count(keys, key, false) - 1);
    return Array.from({ length: count(keys, key, true) - start }, (_, i) => start + i);
  }

  async function read({ from, to }: Part) {
    const data = new Uint8Array(await range!(path, from, to - from));
    if (data.length !== to - from)
      throw new SdbError("SDB_READ_FAILED", "Short sstable range " + id);
    return data;
  }

  const loading = new Map<number, Promise<Directory>>();
  /** Pages of a large index. Pages that are close to each other are read together. */
  async function pages({ offsets, blocks }: Root, wanted: number[]) {
    const kept = await remember(id + "/pages", async () => new RecentPages<Directory>());
    const found = new Map(wanted.map((n) => [n, kept.get(n) ?? loading.get(n)]));
    const missing = wanted
      .filter((n) => !found.get(n))
      .map((n) => ({ n, from: offsets[n], to: offsets[n + 1] }));
    for (const near of grouped(missing)) {
      const data = read(spanOf(near));
      for (const { n, from, to } of near) {
        const page = data
          .then((bytes) =>
            parseFile(path, () => {
              const text = textOf(bytes.subarray(from - near[0].from, to - near[0].from));
              const page = directory(JSON.parse(text) as BlockIndex, blocks![n]);
              kept.add(n, page, text.length);
              return page;
            }),
          )
          .finally(() => loading.delete(n));
        loading.set(n, page);
        found.set(n, page);
      }
    }
    return new Map(
      await Promise.all([...found].map(async ([n, page]) => [n, (await page)!] as const)),
    );
  }

  /** The blocks that can hold the keys, in file order. */
  async function blocksOf(keys: readonly Key[]) {
    const root = await remember(id, load);
    const parts = new Map<number, Part & { low: Key; high: Key }>();
    const add = (list: Directory, key: Key) => {
      for (const n of entries(list, key)) {
        const from = list.offsets[n];
        const part = parts.get(from);
        if (part) {
          if (compare(key, part.low) < 0) part.low = key;
          if (compare(key, part.high) > 0) part.high = key;
        } else parts.set(from, { from, to: list.offsets[n + 1], low: key, high: key });
      }
    };
    if (root.blocks) {
      const wanted = keys.map((key) => [key, entries(root, key)] as const);
      const lists = await pages(root, [...new Set(wanted.flatMap(([, found]) => found))].sort((a, b) => a - b));
      for (const [key, found] of wanted) for (const n of found) add(lists.get(n)!, key);
    } else for (const key of keys) add(root, key);
    return [...parts.values()].sort((a, b) => a.from - b.from);
  }

  const parseRows = (data: Uint8Array) =>
    parseFile(path, () => {
      const text = textOf(data);
      return { rows: JSON.parse(text) as Rows, size: text.length };
    });

  async function many(wanted: readonly unknown[]) {
    if (!Array.isArray(wanted)) throw invalid("many() expects a list of values");
    const keys = [...new Set(wanted)].map((key) => {
      checkKey(name, kind, key);
      return key as Key;
    });
    if (!keys.length) return [];
    // Blocks hold bigint keys as text.
    const stored = new Set<unknown>(kind === "bigint" ? keys.map(String) : keys);
    const parts = await Promise.all(
      grouped(await blocksOf(keys)).map(async (blocks) => {
        const rows: Record<string, unknown>[] = [];
        let block = 0;
        for await (const values of recent.rows(file, blocks, read, parseRows)) {
          // Search only the requested interval, retaining duplicates across block boundaries.
          const { low, high } = blocks[block++];
          const start = count(values, low, false);
          const end = count(values, high, true);
          for (let i = start; i < end; i++) {
            const row = values[i];
            if (low !== high && !stored.has(row[position])) continue;
            rows.push(
              Object.fromEntries(
                columns.map(([column, type], i) => [column, decode(type, row[i])]),
              ),
            );
          }
        }
        return rows;
      }),
    );
    return parts.flat();
  }
  return Object.assign(
    withoutOptions((key: unknown) => many([key])),
    { many: withoutOptions(many) },
  );
}

/** Lookups of one table by key. sdb build generates this from exact() in the config. */
export function sstable<
  S extends LogicalSchema,
  const C extends Record<string, KeyColumn<S>>,
>(
  table: Table<S>,
  searches: C,
  // Build settings stay out of the generated client and the on-disk contract.
  levels: Record<string, number | undefined> = {},
) {
  const logical = table[schemaKey];
  const keys = Object.fromEntries(
    Object.entries(searches).map(([id, column]) => {
      const name = columnName(logical, column);
      if (!keyKinds.includes(logical[name].kind))
        throw Error(`${name} is ${logical[name].kind}, expected text, integer or bigint`);
      return [id, name];
    }),
  );
  return {
    engine,
    logical,
    contract: keys,
    write: (context: SeparateOutput) => writeTable(context, logical, keys, levels),
    bind: (context: SeparateFiles) => {
      // One limit for all the tables of a client.
      const { name: table, shared } = context;
      const recent = (shared.get("blocks") as RecentBlocks | undefined) ?? new RecentBlocks();
      shared.set("blocks", recent);
      return Object.fromEntries(
        Object.entries(keys).map(([id, name]) => [
          id,
          open(logical, name, id, context, recent, table + "/" + id),
        ]),
      ) as { [K in keyof C]: Search<S, C[K]> };
    },
  };
}
