import { SdbError, invalid, parseFile } from "../../../core/errors.js";
import { separate, type SeparateFiles } from "../../../core/engine.js";
import { openInNode, writePagefind, writeSearches } from "#sdb-pagefind-build";
import {
  description,
  request,
  type Request,
  type SearchInput,
  type ArticleOptions,
  type Output,
} from "./articles.js";
import { wordsOf } from "./words.js";
import { copyRow } from "../../../core/copy.js";
import type { Language } from "./language.js";
import { normalizer } from "../../../core/normalize.js";
import { schemaKey, type LogicalSchema, type Table } from "../../../core/logical.js";

type Ranking = Partial<
  Record<"termFrequency" | "termSimilarity" | "pageLength" | "termSaturation", number>
>;
type Pagefind = {
  init(): Promise<void>;
  preload(q: string): Promise<void>;
  destroy(): void;
  search(
    q: string,
    opts?: { filters?: Record<string, string> },
  ): Promise<{
    results: { data(): Promise<{ raw_url: string; excerpt: string }> }[];
  }>;
};

const engine = separate("pagefind");

type Layout = { script?: unknown; language?: unknown };
type Layouts = Record<string, Layout | undefined>;
/** Checks run the script of the published index, so it must be the one this build wrote. */
function sameScript(published?: Layout, next?: Layout) {
  if (
    !published?.script ||
    published.script !== next?.script ||
    published.language !== next?.language
  )
    throw Error(
      "The published index was built with another language, or another version of static-db-builder or Pagefind. Set check.compare.reference to false for this build",
    );
}

/** A Pagefind index of one table, declared in code. */
export function pagefind<
  S extends LogicalSchema,
  K extends keyof S & string,
  F extends keyof S & string = never,
>(
  table: Table<S>,
  options: ArticleOptions<S, F, K> & {
    projection?: "grouped";
    ranking?: Ranking;
    /** Used by the build only. Never part of the generated file. */
    prepare?: Language["prepare"];
  },
) {
  const spec = description(table, options);
  const normalize = normalizer(spec.normalize);
  const words = wordsOf(spec.language);
  return {
    engine,
    logical: table[schemaKey],
    contract: { ...spec, projection: "ranges-v1" },
    capabilities: { match: "language-specific words", score: false, filterBeforeK: true },
    settings: {
      required: spec,
      automatic: {
        projection: options.projection ?? "auto",
        basePath: "revision",
        init: "focus",
        preload: "preload",
      },
      tunable: { ranking: options.ranking ?? {} },
    },
    write: (ctx: Output) => writePagefind(ctx, spec, options.projection, options.prepare),
    verify: sameScript,
    bind(ctx: SeparateFiles) {
      const layout = ctx.layout;
      const single = layout?.mode === "single";
      const starts = single ? [0] : layout?.starts;
      if (
        !single &&
        (layout?.mode !== "grouped" ||
          !Array.isArray(starts) ||
          starts[0] !== 0 ||
          starts.some((x, i) => !Number.isSafeInteger(x) || (i > 0 && x <= starts[i - 1])))
      )
        throw Error("Invalid Pagefind layout");
      const ranges = starts as number[];
      const cache = new Map<number, Promise<Record<K, string>[]>>();
      function load(start: number) {
        const cached = cache.get(start);
        if (cached) return cached;
        const path = single ? "rows.json" : "rows-" + start + ".json";
        const pending = ctx.files(path).then(async (bytes) => {
          if (!bytes) throw new SdbError("SDB_MISSING_FILE", "Missing Pagefind rows " + path);
          const rows = await parseFile(path, () => JSON.parse(new TextDecoder().decode(bytes)));
          if (!Array.isArray(rows)) throw Error("Invalid Pagefind rows " + path);
          return rows as Record<K, string>[];
        });
        cache.set(start, pending);
        pending.catch(() => cache.delete(start));
        return pending;
      }
      async function readRow(url: string) {
        if (typeof url !== "string" || !/^\/(0|[1-9]\d*)$/.test(url))
          throw Error("Invalid Pagefind row reference");
        const id = Number(url.slice(1));
        let lo = 0,
          hi = ranges.length;
        while (lo + 1 < hi) {
          const mid = Math.floor((lo + hi) / 2);
          if (ranges[mid] <= id) lo = mid;
          else hi = mid;
        }
        const start = ranges[lo];
        const row = (await load(start))[id - start];
        if (!row || spec.select.some((k) => typeof row[k as K] !== "string"))
          throw Error("Invalid Pagefind row " + id);
        return row;
      }
      let pending: Promise<Pagefind> | undefined;
      async function open(): Promise<Pagefind> {
        if (!ctx.baseURL)
          return (await openInNode(ctx.files, layout?.script, spec.language, {
            ranking: options.ranking,
          })) as Pagefind;
        const module = await import(/* @vite-ignore */ ctx.baseURL + "pagefind.js");
        return module.createInstance({ basePath: ctx.baseURL, ranking: options.ranking });
      }
      const native = () =>
        (pending ??= open().catch((error) => {
          pending = undefined;
          throw error;
        }));
      let ready: Promise<void> | undefined;
      function warmup() {
        return (ready ??= Promise.all([
          native().then((index) => index.init()),
          single ? load(0) : undefined,
        ])
          .then(() => {})
          .catch((error) => {
            ready = undefined;
            throw error;
          }));
      }
      function attach(input: SearchInput) {
        const focus = () => {
          // An optional speculative read must not reject an unrelated UI event.
          void warmup().catch(() => {});
        };
        input.addEventListener("focus", focus);
        if (input.matches?.(":focus")) focus();
        return () => input.removeEventListener("focus", focus);
      }
      async function search(q: string, opts?: Request<F>) {
        if (typeof q !== "string") throw invalid("The search expects a string");
        const { limit, filters } = request(spec.filterBy, opts);
        if (!limit) return [];
        // Join an in-flight warmup. On failure, try the normal search path.
        if (ready) await ready.catch(() => {});
        const [{ results }] = await Promise.all([
          native().then((index) =>
            index.search(words(normalize(q)), { filters: Object.fromEntries(filters) }),
          ),
          single ? load(0) : undefined,
        ]);
        return Promise.all(
          results.slice(0, limit).map(async (hit) => ({
            row: copyRow(await readRow((await hit.data()).raw_url)),
          })),
        );
      }
      return {
        native,
        attach,
        search: Object.assign(search, {
          warmup,
          preload: async (q: string) => (await native()).preload(words(normalize(q))),
        }),
      };
    },
  };
}

type Declared = ReturnType<typeof pagefind>;
type Searches<I extends Record<string, { bind(ctx: SeparateFiles): { search: unknown } }>> = {
  [K in keyof I]: ReturnType<I[K]["bind"]>["search"] & Pick<ReturnType<Declared["bind"]>, "attach">;
};

/** Named Pagefind searches of one table. sdb build generates this from pagefind() in the config. */
export function pagefindSearches<
  I extends Record<
    string,
    Omit<Declared, "bind"> & { bind(ctx: SeparateFiles): { search: unknown; attach: unknown } }
  >,
>(searches: I) {
  const entries = Object.entries(searches);
  const { logical } = entries[0][1];
  return {
    engine,
    logical,
    contract: Object.fromEntries(entries.map(([id, { contract }]) => [id, contract])),
    write: (ctx: Output) => writeSearches(ctx, searches),
    verify(published: Layouts, next: Layouts) {
      for (const [id] of entries) sameScript(published[id], next[id]);
    },
    bind(ctx: SeparateFiles): Searches<I> {
      return Object.fromEntries(
        entries.map(([id, index]) => {
          const { search, attach } = index.bind({
            ...ctx,
            layout: ctx.layout?.[id] as Record<string, unknown>,
            files: (path) => ctx.files(id + "/" + path),
            range: undefined,
            baseURL: ctx.baseURL && new URL(id + "/", ctx.baseURL).href,
            remember: (key, load) => ctx.remember(id + "/" + key, load),
          });
          return [id, Object.assign(search as object, { attach })];
        }),
      ) as Searches<I>;
    },
  };
}
