import { checkKey, checkOptions, countRows, invalid, type Limit } from "../../../core/errors.js";
import { copyRow } from "../../../core/copy.js";
import {
  columnName,
  integer,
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

/** Stored with every term: the row, and where the term starts in its text. */
const rowKey = "sdb_id";
const placeKey = "sdb_at";

/** The terms that cover the text without gaps, and where each starts in it. */
function cover(value: string, size: number) {
  const chars = Array.from(value);
  const last = chars.length - size;
  return Array.from({ length: Math.ceil(chars.length / size) }, (_, i) => {
    const offset = Math.min(i * size, last);
    return { term: chars.slice(offset, offset + size).join(""), offset };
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
>(
  column: C & Column<S>,
  select: readonly Column<NoInfer<S>, P>[],
  { normalize, tokenize = "bigram" }: { normalize?: Normalize; tokenize?: Tokenize } = {},
) {
  const { logical, name: key } = column;
  const size = termSize(tokenize);
  const spell = normalizer(normalize);
  const names = select.map((selected) => columnName(logical, selected));
  if (!names.length) throw Error("select needs at least one column");
  if (new Set(names).size < names.length) throw Error("select has the same column twice");
  if (names.includes(key))
    throw Error(`select cannot have ${key}, the column to search. To return its text, leave out select`);
  for (const name of ["g", rowKey, placeKey])
    if (names.some((selected) => selected.toLowerCase() === name))
      throw Error(`Column "${name}" is reserved by contains() with select`);
  const table = (name: string) => termFiles(name, { tokenize, normalize, places: true }).postings;
  type Found = Pick<Row<S>, P>;
  type Place = { g: string; [rowKey]: number; [placeKey]: number } & Found;

  return {
    logical,
    tables: (name: string): Record<string, Access> => ({
      [table(name)]: {
        by: "key",
        key: "g",
        keysPerQuery: 1,
        order: [],
        logical: {
          g: text(),
          [rowKey]: integer(),
          [placeKey]: integer(),
          ...Object.fromEntries(names.map((name) => [name, logical[name]])),
        },
      },
    }),
    async prepare(name: string, { db, rows }: PrepareContext) {
      const { preparePlaces } = await import("#sdb-inverted-build");
      const options = { key, projection: names, normalize, size, rowKey, placeKey };
      return { [table(name)]: await preparePlaces(db, rows, options, table(name)) };
    },
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream: Read = read) {
      return async (input: string, options?: Limit): Promise<Found[]> => {
        checkKey(key, "text", input);
        checkOptions(options, ["limit"]);
        const most = countRows(options?.limit);
        const wanted = spell(input);
        if (Array.from(wanted).length < size)
          throw invalid(`contains requires at least ${size} characters`);
        const parts = cover(wanted, size);
        const found = await db.getMany<Place>(
          stream,
          table(name),
          parts.map(({ term }) => term),
        );
        const places = new Map<string, Place[]>(parts.map(({ term }) => [term, []]));
        for (const place of found) places.get(place.g)!.push(place);
        // Start from the rarest term, and keep the places that every other term agrees with.
        const [rarest, ...others] = parts
          .map(({ term, offset }) => ({ offset, places: places.get(term)! }))
          .sort((a, b) => a.places.length - b.places.length);
        const starts = new Map<number, { place: Place; at: Set<number> }>();
        for (const place of rarest.places) {
          const start = place[placeKey] - rarest.offset;
          const known = starts.get(place[rowKey]);
          if (known) known.at.add(start);
          else starts.set(place[rowKey], { place, at: new Set([start]) });
        }
        for (const { offset, places } of others) {
          const here = new Map<number, Set<number>>();
          for (const place of places) {
            const start = place[placeKey] - offset;
            const row = place[rowKey];
            if (!starts.get(row)?.at.has(start)) continue;
            const kept = here.get(row);
            if (kept) kept.add(start);
            else here.set(row, new Set([start]));
          }
          for (const [row, known] of starts) {
            const at = here.get(row);
            if (at) known.at = at;
            else starts.delete(row);
          }
        }
        return Array.from(starts.values())
          .slice(0, most)
          .map(({ place: { g: _, [rowKey]: _row, [placeKey]: _place, ...row } }) =>
            copyRow(row) as unknown as Found,
          );
      };
    },
  };
}
