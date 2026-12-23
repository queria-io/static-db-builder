import { copyRow } from "../../../core/copy.js";
import { filteredReader } from "./planner/reader.js";
import type { PrepareContext } from "./prepare.js";
import {
  text,
  bigint,
  real,
  columnName,
  type LogicalSchema,
  type Column,
  type Row,
  type Value,
} from "../../../core/logical.js";
import { normalizer, type Normalize } from "../../../core/normalize.js";
import type { Access, Match } from "./access.js";
import type { Read, open } from "./planner/reader.js";
type Entry = { g: string; df: number | bigint; idf: number };
/** One logical row. Terms are unique, in first-match order. */
export type TextMatch<R> = { row: R; score: number; matchedTerms: string[] };
export type TextQuery<Q, R> = {
  (q: Q, options: { includeUnfiltered: true }): Promise<TextCandidates<R>>;
  (q: Q, options?: { includeUnfiltered?: false }): Promise<TextMatch<R>[]>;
};
export type TextResult<R, Both extends boolean> = Both extends true
  ? TextCandidates<R>
  : TextMatch<R>[];
export type TextCandidates<R> = {
  unfiltered: TextMatch<R>[];
  filtered: TextMatch<R>[];
  /** Score for matching every selected term. Null if the dictionary recognized none. */
  queryScore: number | null;
};
export type TextOperations<Q, R> = {
  prepare(q: Q): Promise<{
    queryScore: number | null;
    execute<Both extends boolean>(includeUnfiltered: Both): Promise<TextResult<R, Both>>;
  }>;
};
type Choice = {
  g: string;
  df: number;
  idf: number;
  unfiltered: boolean;
};

export function bigram(value: string) {
  const chars = Array.from(value);
  return chars.length < 2 ? chars : [...new Set(chars.slice(1).map((c, i) => chars[i] + c))];
}
type Options<Q, R> = Match<Q, R> & {
  rows?: number;
  document?: string;
  filterBy?: string;
  filterValues: (q: Q) => ReadonlySet<string>;
  /** Required. Higher values consider more bigrams and may fetch more files. */
  maxTerms: number;
  /** Required cumulative document frequency. Above it, search only the requested filter values. */
  unfilteredDfLimit: number;
  tokenize: "bigram";
  normalize?: Normalize;
  projection?: readonly string[];
};
type TextOptions<S extends LogicalSchema, F extends keyof S & string> = {
  /** Column that identifies one document when several rows describe the same one. */
  document?: Column<S> & { kind: "integer" | "bigint" | "text" };
  filterBy?: Column<S, F> & { kind: "text" };
  /** Changes applied before comparing text. Rows keep their original text. */
  normalize?: Normalize;
};
type PartialOptions = {
  match: "partial";
  /** Rarest terms to read per search. Default 8. */
  maxTerms?: number;
  /**
   * Documents to read without where, added up from the rarest term. Terms beyond it are
   * searched only within where. Requires filterBy.
   */
  unfilteredDfLimit?: number;
};
type Where<S extends LogicalSchema, F extends keyof S & string> = {
  /** Several values match any of them. An empty list matches nothing. */
  where?: { [K in F]: NonNullable<Value<S[K]>> | readonly NonNullable<Value<S[K]>>[] };
};
export type PartialResult<R> = {
  matches: TextMatch<R>[];
  /** Score of a row containing every selected term. Null if no term is known. */
  queryScore: number | null;
};
type TextColumn<S extends LogicalSchema> = Column<S> & { kind: "text" };
export function fullText<
  S extends LogicalSchema,
  F extends keyof S & string = never,
  C extends TextColumn<S> = TextColumn<S>,
>(
  column: C & Column<S>,
  opts: TextOptions<NoInfer<S>, F> & PartialOptions,
): ReturnType<typeof partialText<S, F>>;
export function fullText<
  S extends LogicalSchema,
  F extends keyof S & string = never,
  C extends TextColumn<S> = TextColumn<S>,
>(
  column: C & Column<S>,
  opts?: TextOptions<NoInfer<S>, F> & { match?: "contains" },
): ReturnType<typeof containedText<S, F>>;
export function fullText<Q, R>(
  key: string,
  opts: Options<Q, R>,
): ReturnType<typeof termsIndex<Q, R>>;
export function fullText<Q, R>(
  key: string | Column<LogicalSchema>,
  opts: Options<Q, R> | (TextOptions<LogicalSchema, string> & { match?: string }) = {},
) {
  if (typeof key === "string") return termsIndex(key, opts as Options<Q, R>);
  const options = opts as TextOptions<LogicalSchema, string> & { match?: string };
  const { match = "contains" } = options;
  if (match === "partial") return partialText(key, options as typeof options & PartialOptions);
  if (match !== "contains") throw Error("fullText match must be contains or partial");
  return containedText(key, options);
}

type TypedQuery = { text: string; values: ReadonlySet<string> };
function typedIndex<S extends LogicalSchema, F extends keyof S & string>(
  column: Column<S>,
  opts: TextOptions<S, F>,
  terms: Pick<Options<TypedQuery, Row<S>>, "key" | "accept" | "maxTerms" | "unfilteredDfLimit">,
  substring: boolean,
) {
  const { logical, name } = column;
  if (Object.keys(logical).some((k) => k.toLowerCase() === "g"))
    throw Error('Column "g" is reserved by the bigram index');
  const field = opts.filterBy && columnName(logical, opts.filterBy);
  const index = termsIndex<TypedQuery, Row<S>>(
    name,
    {
      document: opts.document && columnName(logical, opts.document),
      filterBy: field,
      projection: Object.keys(logical),
      normalize: opts.normalize,
      order: [],
      tokenize: "bigram",
      filterValues: (q) => q.values,
      ...terms,
    },
    substring,
  );
  // Null means that no row can match.
  function query(text: string, { where }: Where<S, F> = {}): TypedQuery | null {
    if (!where) return { text, values: new Set() };
    const keys = Object.keys(where);
    if (!field || keys.length !== 1 || keys[0] !== field)
      throw Error(field ? "where accepts only " + field : "where requires filterBy");
    const value = where[field as F] as unknown;
    if (value == null) throw Error("missing where value for " + field);
    const values = new Set((Array.isArray(value) ? value : [value]).map(String));
    return values.size ? { text, values } : null;
  }
  return {
    query,
    index: {
      ...index,
      logical,
      tables(name: string) {
        const tables = index.tables(name);
        for (const access of Object.values(tables)) {
          if (access.by === "key")
            access.logical = access.distinct
              ? { g: text(), df: bigint(), idf: real() }
              : { g: text(), ...logical };
          if (access.by === "key" && access.filterBy) access.blankValues = true;
        }
        return tables;
      },
    },
  };
}

/** Read the term dictionary ahead of a search that may follow. The client keeps it. */
const preloader =
  <S extends LogicalSchema>(prepare: TextOperations<TypedQuery, Row<S>>["prepare"]) =>
  async (text: string) => {
    await prepare({ text, values: new Set() });
  };

// A single rare bigram gives a candidate superset. Verify the full substring and filter.
function containedText<S extends LogicalSchema, F extends keyof S & string>(
  column: Column<S>,
  opts: TextOptions<S, F>,
) {
  const spell = normalizer(opts.normalize);
  const { index, query } = typedIndex(
    column,
    opts,
    {
      unfilteredDfLimit: Number.MAX_SAFE_INTEGER,
      maxTerms: Number.MAX_SAFE_INTEGER,
      key: (q) => {
        const text = spell(q.text);
        if (Array.from(text).length < 2) throw Error("fullText requires at least two characters");
        return text;
      },
      accept: (q, row) =>
        row[column.name] != null && spell(String(row[column.name])).includes(spell(q.text)),
    },
    true,
  );
  return {
    ...index,
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream: Read = read) {
      const { prepare } = index.operations(db, name, read, stream);
      const search = async (text: string, options?: Where<S, F>): Promise<TextMatch<Row<S>>[]> => {
        const q = query(text, options);
        return q ? (await prepare(q)).execute(false) : [];
      };
      return Object.assign(search, { preload: preloader(prepare) });
    },
  };
}

function partialText<S extends LogicalSchema, F extends keyof S & string>(
  column: Column<S>,
  opts: TextOptions<S, F> & PartialOptions,
) {
  const spell = normalizer(opts.normalize);
  const { maxTerms = 8, unfilteredDfLimit = Number.MAX_SAFE_INTEGER } = opts;
  if (opts.unfilteredDfLimit !== undefined && !opts.filterBy)
    throw Error("unfilteredDfLimit requires filterBy");
  const { index, query } = typedIndex(
    column,
    opts,
    {
      maxTerms,
      unfilteredDfLimit,
      key: (q) => spell(q.text),
      accept: () => true,
    },
    false,
  );
  return {
    ...index,
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream: Read = read) {
      const { prepare } = index.operations(db, name, read, stream);
      const search = async (
        text: string,
        options?: Where<S, F>,
      ): Promise<PartialResult<Row<S>>> => {
        const q = query(text, options);
        if (!q) return { matches: [], queryScore: null };
        const { queryScore, execute } = await prepare(q);
        return { matches: await execute(false), queryScore };
      };
      return Object.assign(search, { preload: preloader(prepare) });
    },
  };
}

function termsIndex<Q, R>(key: string, opts: Options<Q, R>, substring = false) {
  if (
    opts.tokenize !== "bigram" ||
    (opts.filterBy !== undefined && !opts.filterBy.trim()) ||
    ![opts.unfilteredDfLimit, opts.maxTerms].every((n) => Number.isSafeInteger(n) && n >= 1)
  )
    throw Error("invalid term options");
  const { filterBy } = opts;
  // Separate names stop a client from reading terms spelled the other way.
  const suffix = (opts.normalize ?? []).map((step) => "_" + step).join("");
  const namesOf = (name: string) => ({
    dictionary: name + suffix + "_terms",
    postings: name + suffix + "_rare",
  });
  return {
    features: filterBy ? { filtered: filteredReader } : {},
    tables(name: string): Record<string, Access> {
      const n = namesOf(name);
      return {
        [n.dictionary]: {
          by: "key",
          key: "g",
          rows: opts.rows,
          distinct: true,
          keysPerQuery: substring ? 1 : opts.maxTerms,
          order: [],
        },
        [n.postings]: {
          by: "key",
          key: "g",
          rows: opts.rows,
          // Rows repeat per term, so size this table from its own rows.
          keysPerQuery: 1,
          ...(filterBy && {
            filterBy,
            // Split every oversized term by the filter value unless a limit keeps some whole.
            // A search without where still reads all of its parts.
            unfiltered: {
              table: n.dictionary,
              column: "df",
              max: opts.unfilteredDfLimit === Number.MAX_SAFE_INTEGER ? 1 : opts.unfilteredDfLimit,
            },
          }),
          order: opts.order,
        },
      };
    },
    async prepare(name: string, { db, rows, documents }: PrepareContext) {
      const { prepareText } = await import("#sdb-text-build");
      const options = {
        key,
        id: opts.document,
        filterBy,
        projection: opts.projection,
        documents,
        normalize: opts.normalize,
      };
      return prepareText(db, rows, options, namesOf(name));
    },
    bind(
      db: ReturnType<typeof open>,
      name: string,
      read: Read,
      stream: Read = read,
    ): TextQuery<Q, R> {
      const { prepare } = this.operations(db, name, read, stream);
      return (async (q: Q, options?: { includeUnfiltered?: boolean }) =>
        (await prepare(q)).execute(!!options?.includeUnfiltered)) as TextQuery<Q, R>;
    },
    operations(
      db: ReturnType<typeof open>,
      name: string,
      read: Read,
      stream: Read = read,
    ): TextOperations<Q, R> {
      const names = namesOf(name);
      const scoreOf = (chosen: readonly Choice[]) =>
        chosen.length ? chosen.reduce((n, t) => n + t.idf, 0) : null;
      async function terms(q: Q) {
        const entries = await db.getMany<Entry>(read, names.dictionary, bigram(opts.key(q)));
        let total = 0;
        return entries
          .map((r) => ({ g: r.g, df: Number(r.df), idf: r.idf }))
          .sort((a, b) => a.df - b.df || (a.g < b.g ? -1 : a.g > b.g ? 1 : 0))
          .slice(0, opts.maxTerms)
          .map((e) => ({
            ...e,
            unfiltered: (total += e.df) <= opts.unfilteredDfLimit,
          }));
      }
      async function postings(
        q: Q,
        chosen: readonly Choice[],
        codes: ReadonlySet<string>,
        both: boolean,
      ) {
        type Posting = R & { g: string };
        const reads = chosen.flatMap(({ g, unfiltered }) => {
          if (!unfiltered && !codes.size) return [];
          return [
            db
              .get<Posting>(
                stream,
                names.postings,
                g,
                (unfiltered && both) || !codes.size ? undefined : codes,
              )
              .then((rows) => rows.filter((r) => opts.accept(q, r))),
          ];
        });
        return (await Promise.all(reads)).flat();
      }

      async function score(q: Q, chosen: readonly Choice[], both: boolean) {
        const codes = opts.filterValues(q);
        const queryScore = scoreOf(chosen);

        const inScope = (row: R) =>
          !codes.size || !filterBy || codes.has((row as Record<string, string>)[filterBy]);
        // A substring check proves every selected bigram matched. Read only the
        // rarest posting and keep repeated source rows in their original order.
        if (substring) {
          const filtered: TextMatch<R>[] = [];
          const unfiltered: TextMatch<R>[] = [];
          for (const { g, ...payload } of await postings(q, chosen.slice(0, 1), codes, both)) {
            const hit = {
              row: copyRow(payload) as R,
              score: queryScore!,
              matchedTerms: chosen.map((t) => t.g),
            };
            if (inScope(hit.row)) filtered.push(hit);
            if (both) unfiltered.push(hit);
          }
          return { filtered, unfiltered, queryScore };
        }
        const entries = new Map(chosen.map((t) => [t.g, t]));
        const local = new Map<string, TextMatch<R>>();
        const global = new Map<string, TextMatch<R>>();
        function add(map: typeof local, id: string, row: R, term: Choice) {
          const hit = map.get(id);
          if (!hit) map.set(id, { row, score: term.idf, matchedTerms: [term.g] });
          else if (!hit.matchedTerms.includes(term.g)) {
            hit.score += term.idf;
            hit.matchedTerms.push(term.g);
          }
        }
        for (const { g, ...payload } of await postings(q, chosen, codes, both)) {
          const row = copyRow(payload) as R;
          const term = entries.get(g)!;
          // Same projected columns across postings. Keep distinct source variants.
          const id = JSON.stringify(row, (_, v) => (typeof v === "bigint" ? String(v) : v));
          if (inScope(row)) add(local, id, row, term);
          if (both && term.unfiltered) add(global, id, row, term);
        }
        return { filtered: [...local.values()], unfiltered: [...global.values()], queryScore };
      }
      return {
        async prepare(q) {
          const chosen = await terms(q);
          return {
            queryScore: scoreOf(chosen),
            async execute<Both extends boolean>(both: Both) {
              const result = await score(q, chosen, both);
              return (both ? result : result.filtered) as TextResult<R, Both>;
            },
          };
        },
      };
    },
  };
}
