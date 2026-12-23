import { engine } from "./parquet-client.js";
import { planFallbackConcurrency } from "./planner/concurrency.js";
import type { Read, open } from "./search.js";
import type { TextOperations, TextResult } from "./full-text.js";
type Resolve<Q, R, A, C, Both extends boolean> = {
  includeUnfiltered?: Both;
  resolveExact(q: Q, matches: R[]): A | null;
  context?(q: Q, matches: R[], lookup: (key: string) => Promise<R[]>): Promise<C>;
  resolveText(q: Q, matches: R[], candidates: TextResult<R, Both>, context: C | undefined): A;
};

type Reader = ReturnType<typeof open>;
type ExactAccess<Q, R> = {
  bind(db: Reader, name: string, read: Read): (q: Q) => Promise<R[]>;
  lookup(db: Reader, name: string, read: Read): (q: Q, key: string) => Promise<R[]>;
};
type TextAccess<Q, R> = {
  operations(db: Reader, name: string, read: Read, stream: Read): TextOperations<Q, R>;
};

/** Compose two named indexes. Only preparation can be speculative. */
export function exactThenText<E extends string, T extends string, Q, R>(
  indexes: Record<E, ExactAccess<Q, R>> & Record<T, TextAccess<Q, R>>,
  options: {
    exact: E;
    text: T;
    prefetch?: boolean | ((q: Q) => boolean);
    overrides?: { concurrency?: number };
  },
) {
  const { exact, text, prefetch = true } = options;
  const concurrency = planFallbackConcurrency(options.overrides?.concurrency);
  async function search<A, C = never, Both extends boolean = false>(
    db: ReturnType<typeof open>,
    read: Read,
    queries: readonly Q[],
    resolve: Resolve<Q, R, A, C, Both>,
    stream: Read = read,
  ): Promise<A[]> {
    const match = indexes[exact].bind(db, exact, read);
    const lookup = indexes[exact].lookup(db, exact, stream);
    const { prepare } = indexes[text].operations(db, text, read, stream);
    // Observe failures immediately, but surface them only for queries that need fallback.
    async function start(q: Q) {
      try {
        return { prepared: await prepare(q) };
      } catch (error) {
        return { error };
      }
    }
    const exactResults = Promise.all(queries.map((q) => match(q)));
    const speculative = queries.map((q) =>
      (typeof prefetch === "function" ? prefetch(q) : prefetch) ? start(q) : undefined,
    );
    const matches = await exactResults;
    const answers = new Array<A>(queries.length);
    const pending: number[] = [];
    queries.forEach((q, i) => {
      const answer = resolve.resolveExact(q, matches[i]);
      if (answer === null) pending.push(i);
      else answers[i] = answer;
    });
    let next = 0;
    async function run() {
      while (next < pending.length) {
        const i = pending[next++];
        const q = queries[i];
        const rows = matches[i];
        const [result, context] = await Promise.all([
          (async () => {
            const result = await (speculative[i] ?? start(q));
            if ("error" in result) throw result.error;
            return result.prepared.execute(resolve.includeUnfiltered ?? (false as Both));
          })(),
          resolve.context?.(q, rows, (key) => lookup(q, key)),
        ]);
        answers[i] = resolve.resolveText(q, rows, result, context);
      }
    }
    await Promise.all(Array.from({ length: concurrency(pending.length) }, run));
    return answers;
  }

  return Object.assign(search, {
    engine,
    client:
      (db: ReturnType<typeof open>, read: Read, stream: Read) =>
      <A, C = never, Both extends boolean = false>(
        queries: readonly Q[],
        resolve: Resolve<Q, R, A, C, Both>,
      ) =>
        search(db, read, queries, resolve, stream),
  });
}
