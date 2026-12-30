import { checkKey, checkOptions, countRows, invalid, type Limit } from "../../../core/errors.js";
import { withSignal } from "../../../core/read.js";
import { copyRow } from "../../../core/copy.js";
import type { Column, LogicalSchema, Row } from "../../../core/logical.js";
import { termIndex, type TermOptions, type TermWhere } from "./inverted.js";
import type { Read, open } from "./planner/reader.js";
import { termsOf } from "./terms.js";

/** Rows whose column contains the text. */
export function contains<
  S extends LogicalSchema,
  F extends keyof S & string = never,
  C extends Column<S> & { kind: "text" } = Column<S> & { kind: "text" },
>(
  column: C & Column<S>,
  options: TermOptions<NoInfer<S>, F> & { postingRows?: number | "auto"; order?: readonly string[] } = {},
) {
  const { postingRows } = options;
  if (postingRows !== undefined) {
    if (postingRows !== "auto" && (!Number.isSafeInteger(postingRows) || postingRows < 1))
      throw Error("postingRows must be a positive integer");
    if (options.document) throw Error("postingRows cannot be used with document");
  }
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
      const terms = (signal?: AbortSignal) =>
        openTerms(db, name, withSignal(read, signal), withSignal(stream, signal));
      type Cancel = { signal?: AbortSignal };
      type Filter = TermWhere<S, F>;
      type State = {
        query: string;
        term: string;
        firstFile?: number;
        chunks: number;
        selected?: number[];
        next: number;
        buffer: Row<S>[];
        offset: number;
      };
      // Bind cursors to this index and version. Never mutate a previous page's state:
      // repeating a request after a failed fetch must not skip any candidates.
      const cursors = new WeakMap<object, State>();

      async function scan(
        text: string,
        filter: Filter,
        limit: number,
        signal?: AbortSignal,
        page?: { cursor?: object },
      ) {
        const { candidates, rows, matchingChunks, batchRows } = terms(signal);
        checkKey(column.name, "text", text);
        const values = filterValues(filter);
        const wanted = spell(text);
        if (Array.from(wanted).length < size)
          throw invalid(`contains requires at least ${size} characters`);
        const cursor = page?.cursor;
        const query = page ? JSON.stringify([text, values && [...values].sort()]) : "";
        let state: State;
        if (cursor !== undefined) {
          const previous = cursors.get(cursor);
          if (!previous || previous.query !== query)
            throw invalid("invalid cursor for this search");
          state = { ...previous };
        } else {
          if (!limit || values?.size === 0) return { rows: [], nextCursor: undefined };
          const found = await candidates(text);
          signal?.throwIfAborted();
          if (found.length < termsOf(wanted, size).length)
            return { rows: [], nextCursor: undefined };
          const [rarest] = found.sort((a, b) => a.df - b.df || (a.text < b.text ? -1 : 1));
          const chunks = batchRows ? Math.ceil(rarest.df / batchRows) : 1;
          const selected =
            chunks > 1 && values ? await matchingChunks(rarest.text, values) : undefined;
          state = {
            query,
            term: rarest.text,
            firstFile: rarest.firstFile,
            chunks: selected?.length ?? chunks,
            selected,
            next: 0,
            buffer: [],
            offset: 0,
          };
        }

        // A new page consumes any buffered matches before starting a fresh window.
        const maxParallel = 32;
        let width = limit === Infinity ? maxParallel : 1;
        const result: Row<S>[] = [];
        for (;;) {
          signal?.throwIfAborted();
          while (state.offset < state.buffer.length) {
            const row = state.buffer[state.offset];
            const value = row[column.name];
            if (value != null && spell(String(value)).includes(wanted)) {
              // Leave the first extra match in the buffer for the next page.
              if (result.length === limit) {
                const nextCursor = {};
                cursors.set(nextCursor, state);
                return { rows: result, nextCursor };
              }
              result.push(cursor ? copyRow(row) : row);
              if (!page && result.length === limit) return { rows: result, nextCursor: undefined };
            }
            state.offset++;
          }
          if (state.next === state.chunks) return { rows: result, nextCursor: undefined };
          const count = Math.min(width, state.chunks - state.next);
          // Promise.all preserves batch order even when a later read finishes first.
          const batches = await Promise.all(Array.from({ length: count }, (_, i) => {
            const index = state.next + i;
            const chunk = state.selected?.[index] ?? index;
            const key = postingRows ? chunk + ":" + state.term : state.term;
            const file = state.firstFile === undefined ? undefined : state.firstFile + chunk;
            return rows(key, filter, file);
          }));
          state.buffer = count === 1 ? batches[0] : batches.flat();
          state.next += count;
          width = Math.min(width * 2, maxParallel);
          state.offset = 0;
        }
      }

      async function search(text: string, options?: Filter & Limit & Cancel): Promise<Row<S>[]> {
        checkOptions(options, ["where", "limit", "signal"]);
        const { limit, signal, ...filter } = options ?? {};
        return (await scan(text, filter, countRows(limit), signal)).rows;
      }
      return Object.assign(search, {
        async page(text: string, options: Filter & Cancel & { limit: number; cursor?: object }) {
          checkOptions(options, ["where", "limit", "cursor", "signal"]);
          if (!options || !Number.isSafeInteger(options.limit) || options.limit < 1)
            throw invalid("limit must be a positive integer");
          const { limit, cursor, signal, ...filter } = options;
          const result = await scan(text, filter, limit, signal, { cursor });
          return { ...result, hasMore: result.nextCursor !== undefined };
        },
        /** Read the terms ahead of a search that may follow. The client keeps them. */
        async preload(text: string, options?: Cancel) {
          checkOptions(options, ["signal"]);
          await terms(options?.signal).candidates(text);
          options?.signal?.throwIfAborted();
        },
      });
    },
  };
}
