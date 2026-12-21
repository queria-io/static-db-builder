import { openAssets } from "./engine.js";
import { writeJson } from "#sdb-json-build";
import {
  description,
  loadRows,
  project,
  request,
  type Request,
  type SearchInput,
  type ArticleOptions,
  type Assets,
  type Output,
} from "./articles.js";
import { schemaKey, type LogicalSchema, type Table } from "./logical.js";

const fold = (text: string) => text.normalize("NFKC").toLowerCase();

export function json<
  S extends LogicalSchema,
  K extends keyof S & string,
  F extends keyof S & string = never,
>(table: Table<S>, options: ArticleOptions<S, F, K>) {
  const spec = description(table, options);
  return {
    openAssets,
    engine: "json",
    logical: table[schemaKey],
    contract: spec,
    capabilities: { match: "NFKC lower substring", score: false, filterBeforeK: true },
    write: (ctx: Output) => writeJson(ctx, spec),
    bindAssets(ctx: Assets) {
      const read = loadRows(ctx);
      return {
        native: read,
        // Direct search needs no engine initialization.
        attach(_input: SearchInput) {
          return () => {};
        },
        async search(q: string, opts?: Request<F>) {
          const { limit, filters } = request(spec.filterBy, opts);
          const term = fold(q.trim());
          const hits: { row: Record<K, string> }[] = [];
          if (limit)
            for (const row of await read()) {
              if (
                filters.every(([k, v]) => row[k] === v) &&
                spec.fields.some((k) => fold(row[k]).includes(term))
              ) {
                hits.push({ row: project(row, spec.select) as Record<K, string> });
                if (hits.length === limit) break;
              }
            }
          return hits;
        },
      };
    },
  };
}
