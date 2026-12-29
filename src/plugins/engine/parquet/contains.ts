import { checkKey, checkOptions, countRows, invalid, type Limit } from "../../../core/errors.js";
import type { Column, LogicalSchema, Row } from "../../../core/logical.js";
import { termIndex, type TermOptions, type TermWhere } from "./inverted.js";
import type { Read, open } from "./planner/reader.js";
import { termsOf } from "./terms.js";

/** Rows whose column contains the text. */
export function contains<
  S extends LogicalSchema,
  F extends keyof S & string = never,
  C extends Column<S> & { kind: "text" } = Column<S> & { kind: "text" },
>(column: C & Column<S>, options: TermOptions<NoInfer<S>, F> = {}) {
  // Every term is looked up, but only the rarest one is read.
  const {
    size,
    spell,
    open: openTerms,
    filterValues,
    ...index
  } = termIndex<S, F>(column, options, {
    termsPerQuery: 1,
  });
  return {
    ...index,
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream: Read = read) {
      const { terms, rows } = openTerms(db, name, read, stream);
      async function search(text: string, options?: TermWhere<S, F> & Limit): Promise<Row<S>[]> {
        checkKey(column.name, "text", text);
        // Checked also when no row can match.
        checkOptions(options, ["where", "limit"]);
        const { limit, ...filter } = options ?? {};
        const most = countRows(limit);
        filterValues(filter);
        const wanted = spell(text);
        if (Array.from(wanted).length < size)
          throw invalid(`contains requires at least ${size} characters`);
        const found = await terms(text);
        // A term missing from the index means that no row contains the text.
        if (found.length < termsOf(wanted, size).length) return [];
        const [rarest] = found.sort((a, b) => a.df - b.df || (a.text < b.text ? -1 : 1));
        const matched = (await rows(rarest.text, filter)).filter((row) => {
          const value = row[column.name];
          return value != null && spell(String(value)).includes(wanted);
        });
        return matched.slice(0, most);
      }
      return Object.assign(search, {
        /** Read the terms ahead of a search that may follow. The client keeps them. */
        async preload(text: string) {
          await terms(text);
        },
      });
    },
  };
}

/** Filter the base even if the replacement text does not match the query. */
export function combineContains<
  K extends string,
  A extends Record<K, string | number | bigint>,
  B extends Record<K, A[K]> = never,
>(
  key: K,
  original: (text: string) => Promise<A[]>,
  changes?: (text: string) => Promise<B[]>,
  removed?: () => Promise<Record<K, A[K]>[]>,
) {
  let hidden: Promise<Set<A[K]>> | undefined;
  // Load the exclusion set alongside the first search. Concurrent searches share it.
  function exclusions() {
    if (!removed) return;
    return (hidden ??= removed()
      .then((rows) => new Set(rows.map((row) => row[key])))
      .catch((error) => {
        hidden = undefined;
        throw error;
      }));
  }
  return async (text: string): Promise<(A | B)[]> => {
    const [old, fresh, skip] = await Promise.all([original(text), changes?.(text), exclusions()]);
    const kept = skip ? old.filter((row) => !skip.has(row[key])) : old;
    return fresh ? [...kept, ...fresh] : kept;
  };
}
