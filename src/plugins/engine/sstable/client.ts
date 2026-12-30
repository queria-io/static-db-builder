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
import { RecentBlocks, type Rows } from "./blocks.js";

const engine = separate("sstable");

type Key = string | number | bigint;
type KeyColumn<S extends LogicalSchema> = {
  [K in keyof S & string]: S[K]["kind"] extends KeyKind ? Column<S, K> : never;
}[keyof S & string];
type Search<S extends LogicalSchema, C> =
  C extends Column<S, infer K>
    ? {
        (key: NonNullable<Value<S[K]>>): Promise<Row<S>[]>;
        /** Rows of several values. Neighboring blocks are read together. */
        many(keys: readonly NonNullable<Value<S[K]>>[]): Promise<Row<S>[]>;
      }
    : never;

/** The first key and the length of each block, in file order. */
export type BlockIndex = { keys: (string | number)[]; lengths: number[] };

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

function comparator(kind: KeyKind): (stored: string | number, key: Key) => number {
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

  async function load() {
    const data = await files(id + "/index.zst");
    if (!data) throw new SdbError("SDB_MISSING_FILE", "Missing sstable index " + id);
    const { keys, lengths } = (await parseFile(id + "/index.zst", () =>
      parse(new Uint8Array(data)),
    )) as BlockIndex;
    const offsets = [0];
    for (const length of lengths) offsets.push(offsets.at(-1)! + length);
    return { keys, offsets };
  }
  const index = () => remember(id, load);

  /** Number of blocks whose first key is before the key, or also equal to it. */
  function count(keys: BlockIndex["keys"], key: Key, equal: boolean) {
    let lo = 0;
    let hi = keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const order = compare(keys[mid], key);
      if (order < 0 || (equal && order === 0)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Runs of blocks that can hold the keys, in file order. Runs that touch are merged. */
  function runsOf(keys: BlockIndex["keys"], wanted: readonly Key[]) {
    const runs: { start: number; end: number }[] = [];
    const found = wanted
      // Rows of one key can start in the block before the first one that begins with the key.
      .map((key) => ({
        start: Math.max(0, count(keys, key, false) - 1),
        end: count(keys, key, true),
      }))
      .filter(({ end }) => end)
      .sort((a, b) => a.start - b.start);
    for (const { start, end } of found) {
      const last = runs.at(-1);
      if (last && start <= last.end) last.end = Math.max(last.end, end);
      else runs.push({ start, end });
    }
    return runs;
  }

  async function many(wanted: readonly unknown[]) {
    if (!Array.isArray(wanted)) throw invalid("many() expects a list of values");
    const keys = [...new Set(wanted)].map((key) => {
      checkKey(name, kind, key);
      return key as Key;
    });
    if (!keys.length) return [];
    // Blocks hold bigint keys as text.
    const stored = new Set<unknown>(kind === "bigint" ? keys.map(String) : keys);
    const { keys: firsts, offsets } = await index();
    const parts = await Promise.all(
      runsOf(firsts, keys).map(async ({ start, end }) => {
        const read = async (start: number, end: number) => {
          const from = offsets[start];
          const data = new Uint8Array(await range!(id + "/data.sst", from, offsets[end] - from));
          if (data.length !== offsets[end] - from)
            throw new SdbError("SDB_READ_FAILED", "Short sstable range " + id);
          // A copy, so that a block that is kept does not keep the whole range.
          return (block: number) => data.slice(offsets[block] - from, offsets[block + 1] - from);
        };
        const parseRows = (data: Uint8Array) =>
          parseFile(id + "/data.sst", () => {
            const text = textOf(data);
            return { rows: JSON.parse(text) as Rows, size: text.length };
          });
        const rows: Record<string, unknown>[] = [];
        for await (const values of recent.rows(file, start, end, read, parseRows)) {
          for (const row of values)
            if (stored.has(row[position]))
              rows.push(
                Object.fromEntries(
                  columns.map(([column, type], i) => [column, decode(type, row[i])]),
                ),
              );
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
