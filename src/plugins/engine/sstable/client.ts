import { decompress } from "fzstd";
import { separate, type SeparateFiles, type SeparateOutput } from "../../../core/engine.js";
import {
  columnName,
  schemaKey,
  type Column,
  type LogicalColumn,
  type LogicalSchema,
  type Row,
  type Table,
  type Value,
} from "../../../core/logical.js";
import { writeTable } from "#sdb-sstable-build";

const engine = separate("sstable");

type KeyKind = "text" | "integer" | "bigint";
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

const keyTypes = { text: "string", integer: "number", bigint: "bigint" } as const;
function checkKey(name: string, kind: KeyKind, key: unknown): asserts key is Key {
  if (typeof key !== keyTypes[kind] || (kind === "integer" && !Number.isSafeInteger(key)))
    throw TypeError(`${name} expects ${kind === "integer" ? "an integer" : `a ${keyTypes[kind]}`}`);
}

/** Reverses the conversion to JSON in build.ts. */
function decode(column: LogicalColumn, value: unknown): unknown {
  if (value === null) return null;
  switch (column.kind) {
    case "bigint":
      return BigInt(value as string);
    case "date":
    case "timestamp":
      return new Date(value as number);
    case "bytes":
      return Uint8Array.from(atob(value as string), (c) => c.charCodeAt(0));
    case "list":
      return (value as unknown[]).map((item) => decode(column.element, item));
    case "struct":
      return Object.fromEntries(
        Object.entries(column.fields).map(([name, field]) => [
          name,
          decode(field, (value as Record<string, unknown>)[name] ?? null),
        ]),
      );
    default:
      return value;
  }
}

const parse = (data: Uint8Array): unknown =>
  JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decompress(data)));

function open(
  logical: LogicalSchema,
  name: string,
  id: string,
  { files, range, remember }: SeparateFiles,
) {
  if (!range)
    throw Error("The sstable engine reads parts of a file. Pass range to createClient");
  const kind = logical[name].kind as KeyKind;
  const columns = Object.entries(logical);
  const position = columns.findIndex(([column]) => column === name);
  const compare = comparator(kind);

  async function load() {
    const data = await files(id + "/index.zst");
    if (!data) throw Error("Missing sstable index " + id);
    const { keys, lengths } = parse(new Uint8Array(data)) as BlockIndex;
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
    const keys = [...new Set(wanted)].map((key) => {
      checkKey(name, kind, key);
      return key;
    });
    if (!keys.length) return [];
    // Blocks hold bigint keys as text.
    const stored = new Set<unknown>(kind === "bigint" ? keys.map(String) : keys);
    const { keys: firsts, offsets } = await index();
    const parts = await Promise.all(
      runsOf(firsts, keys).map(async ({ start, end }) => {
        const from = offsets[start];
        const data = new Uint8Array(await range!(id + "/data.sst", from, offsets[end] - from));
        if (data.length !== offsets[end] - from) throw Error("Short sstable range " + id);
        const rows: Record<string, unknown>[] = [];
        for (let block = start; block < end; block++) {
          const bytes = data.subarray(offsets[block] - from, offsets[block + 1] - from);
          for (const values of parse(bytes) as unknown[][])
            if (stored.has(values[position]))
              rows.push(
                Object.fromEntries(
                  columns.map(([column, type], i) => [column, decode(type, values[i])]),
                ),
              );
        }
        return rows;
      }),
    );
    return parts.flat();
  }
  return Object.assign((key: unknown) => many([key]), { many });
}

/** Lookups of one table by key. sdb build generates this from exact() in the config. */
export function sstable<
  S extends LogicalSchema,
  const C extends Record<string, KeyColumn<S>>,
>(table: Table<S>, searches: C) {
  const logical = table[schemaKey];
  const keys = Object.fromEntries(
    Object.entries(searches).map(([id, column]) => {
      const name = columnName(logical, column);
      if (!Object.hasOwn(keyTypes, logical[name].kind))
        throw Error(`${name} is ${logical[name].kind}, expected text, integer or bigint`);
      return [id, name];
    }),
  );
  return {
    engine,
    logical,
    contract: keys,
    write: (context: SeparateOutput) => writeTable(context, logical, keys),
    bind: (context: SeparateFiles) =>
      Object.fromEntries(
        Object.entries(keys).map(([id, name]) => [id, open(logical, name, id, context)]),
      ) as { [K in keyof C]: Search<S, C[K]> },
  };
}
