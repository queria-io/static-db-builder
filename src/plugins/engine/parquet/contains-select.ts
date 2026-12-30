import { checkKey, checkOptions, countRows, invalid, type Limit } from "../../../core/errors.js";
import { withSignal } from "../../../core/read.js";
import { copyRow } from "../../../core/copy.js";
import {
  columnName,
  integer,
  list,
  text,
  type Column,
  type LogicalSchema,
  type Row,
} from "../../../core/logical.js";
import { normalizer, type Normalize } from "../../../core/normalize.js";
import type { Access } from "./access.js";
import { termFiles } from "./inverted.js";
import type { PrepareContext } from "./prepare.js";
import type { Read, open } from "./planner/reader.js";
import { termSize, type Tokenize } from "./terms.js";

/**
 * Stored with every term, as lists: the numbers of the rows that have it, how many times each row
 * has it, and where it starts in their texts, one row after another.
 */
const stored = { row: "sdb_id", count: "sdb_count", place: "sdb_at" } as const;
type Postings = { g: string; sdb_id: number[]; sdb_count: number[]; sdb_at: number[] };

/** Where a text can start: rows by their position in the lists of one term, and starts in each. */
type Starts = { row: number; index: number; at: number[] }[];

/** The terms that cover the text without gaps, and where each starts in it. */
function cover(value: string, size: number) {
  const chars = Array.from(value);
  const last = chars.length - size;
  return Array.from({ length: Math.ceil(chars.length / size) }, (_, i) => {
    const offset = Math.min(i * size, last);
    return { term: chars.slice(offset, offset + size).join(""), offset };
  });
}

function startsOf({ sdb_id, sdb_count, sdb_at }: Postings, offset: number): Starts {
  let next = 0;
  return sdb_id.map((row, index) => {
    const from = next;
    next += sdb_count[index];
    return { row, index, at: sdb_at.slice(from, next).map((place) => place - offset) };
  });
}

/** The starts that another term agrees with. Both lists are in the order of the rows. */
function agree(starts: Starts, { sdb_id, sdb_count, sdb_at }: Postings, offset: number): Starts {
  let i = 0;
  let next = 0;
  return starts.flatMap((start) => {
    while (i < sdb_id.length && sdb_id[i] < start.row) next += sdb_count[i++];
    if (sdb_id[i] !== start.row) return [];
    const places = sdb_at.slice(next, next + sdb_count[i]);
    // Both are in ascending order, so one pass is enough also when a term repeats many times.
    let p = 0;
    const at = start.at.filter((place) => {
      while (places[p] < place + offset) p++;
      return places[p] === place + offset;
    });
    return at.length ? [{ ...start, at }] : [];
  });
}

/**
 * Rows whose column contains the text, without that column. The index holds the position of every
 * term instead of the text, so the terms next to each other tell which rows match.
 */
export function containsSelect<
  S extends LogicalSchema,
  P extends keyof S & string,
  C extends Column<S> & { kind: "text" } = Column<S> & { kind: "text" },
  const N extends string = never,
>(
  column: C & Column<S>,
  select: readonly Column<NoInfer<S>, P>[],
  {
    normalize,
    tokenize = "bigram",
    order = [],
    position,
  }: {
    normalize?: Normalize;
    tokenize?: Tokenize;
    /** Order of the results. Only the build uses it, so the generated code omits it. */
    order?: readonly string[];
    /** Name of a number to add to each result: where the text first starts, 0 at the beginning. */
    position?: N;
  } = {},
) {
  const { logical, name: key } = column;
  const size = termSize(tokenize);
  const spell = normalizer(normalize);
  const names = select.map((selected) => columnName(logical, selected));
  if (!names.length) throw Error("select needs at least one column");
  if (new Set(names).size < names.length) throw Error("select has the same column twice");
  if (names.includes(key))
    throw Error(`select cannot have ${key}, the column to search. To return its text, leave out select`);
  for (const name of ["g", ...Object.values(stored)])
    if (names.some((selected) => selected.toLowerCase() === name))
      throw Error(`Column "${name}" is reserved by contains() with select`);
  const table = (name: string) => termFiles(name, { tokenize, normalize, places: true }).postings;
  if (position !== undefined && (!position || names.includes(position)))
    throw Error(`position must be a name that select does not have: ${position}`);
  type Found = Pick<Row<S>, P> & Record<N, number>;

  return {
    logical,
    tables: (name: string): Record<string, Access> => ({
      [table(name)]: {
        by: "key",
        key: "g",
        keysPerQuery: 1,
        list: stored.place,
        order: [],
        logical: {
          g: text(),
          ...Object.fromEntries(Object.values(stored).map((name) => [name, list(integer())])),
          ...Object.fromEntries(names.map((name) => [name, list(logical[name])])),
        },
      },
    }),
    async prepare(name: string, { db, rows }: PrepareContext) {
      const { preparePlaces } = await import("#sdb-inverted-build");
      const options = { key, projection: names, order, normalize, size, names: stored };
      return { [table(name)]: await preparePlaces(db, rows, options, table(name)) };
    },
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream: Read = read) {
      return async (input: string, options?: Limit & { signal?: AbortSignal }): Promise<Found[]> => {
        checkKey(key, "text", input);
        checkOptions(options, ["limit", "signal"]);
        const most = countRows(options?.limit);
        const wanted = spell(input);
        if (Array.from(wanted).length < size)
          throw invalid(`contains requires at least ${size} characters`);
        const parts = cover(wanted, size);
        const found = new Map(
          (await db.getMany<Postings>(withSignal(stream, options?.signal), table(name), parts.map(({ term }) => term))).map(
            (postings) => [postings.g, postings],
          ),
        );
        options?.signal?.throwIfAborted();
        if (parts.some(({ term }) => !found.has(term))) return [];
        // Start from the rarest term, and keep the places that every other term agrees with.
        const [rarest, ...others] = parts
          .map(({ term, offset }) => ({ offset, postings: found.get(term)! }))
          .sort((a, b) => a.postings.sdb_id.length - b.postings.sdb_id.length);
        const columns = rarest.postings as unknown as Record<string, unknown[]>;
        const rowAt = (index: number, start: number) => {
          const row = Object.fromEntries(names.map((name) => [name, columns[name][index]]));
          return { ...copyRow(row), ...(position !== undefined && { [position]: start }) } as Found;
        };
        if (!others.length) {
          const { sdb_count, sdb_at } = rarest.postings;
          let next = 0;
          return sdb_count.slice(0, most).map((count, index) => {
            const start = sdb_at[next];
            next += count;
            return rowAt(index, start);
          });
        }
        let starts = startsOf(rarest.postings, rarest.offset);
        for (const { postings, offset } of others) starts = agree(starts, postings, offset);
        return starts.slice(0, most).map(({ index, at }) => rowAt(index, at[0]));
      };
    },
  };
}
