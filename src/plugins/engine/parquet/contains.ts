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
    ...index
  } = termIndex<S, F>(column, options, {
    termsPerQuery: 1,
  });
  return {
    ...index,
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream: Read = read) {
      const { terms, rows } = openTerms(db, name, read, stream);
      async function search(text: string, options?: TermWhere<S, F>): Promise<Row<S>[]> {
        const wanted = spell(text);
        if (Array.from(wanted).length < size)
          throw Error(`contains requires at least ${size} characters`);
        const found = await terms(text);
        // A term missing from the index means that no row contains the text.
        if (found.length < termsOf(wanted, size).length) return [];
        const [rarest] = found.sort((a, b) => a.df - b.df || (a.text < b.text ? -1 : 1));
        return (await rows(rarest.text, options)).filter((row) => {
          const value = row[column.name];
          return value != null && spell(String(value)).includes(wanted);
        });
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
