import { checkSettings } from "../../../core/settings.js";
import { checkKey, checkObject, checkOptions, invalid, valid } from "../../../core/errors.js";
import { copyRow } from "../../../core/copy.js";
import { filteredReader } from "./planner/reader.js";
import type { PrepareContext } from "./prepare.js";
import {
  text,
  bigint,
  integer,
  list,
  nullable,
  real,
  columnName,
  type LogicalSchema,
  type Column,
  type Row,
  type Value,
} from "../../../core/logical.js";
import { normalizer, type Normalize } from "../../../core/normalize.js";
import type { Access } from "./access.js";
import type { Read, open } from "./planner/reader.js";
import { termSize, termsOf, type Tokenize } from "./terms.js";

/** Browsers open about six HTTP/1.1 connections to a host. A seventh file waits for a round trip. */
const filesAtOnce = 6;

/**
 * Files of a term index, by what they hold. Separate names stop a client from reading terms
 * spelled or cut the other way.
 */
export function termFiles(
  name: string,
  {
    tokenize = "bigram",
    normalize = [],
    places = false,
    postingRows,
  }: { tokenize?: Tokenize; normalize?: Normalize; places?: boolean; postingRows?: number | "auto" },
) {
  const steps = [
    ...(postingRows ? ["chunks" + postingRows] : []),
    ...(places ? ["places"] : []),
    ...(tokenize === "bigram" ? [] : [tokenize]),
    ...normalize,
  ].join("_");
  const folder = steps ? name + "." + steps : name;
  return { dictionary: folder + ".terms", postings: folder + ".rare" };
}

/** A term found in the index. */
export type Term = {
  text: string;
  /** Documents that contain the term. */
  df: number;
  /** ln(all documents / df). Rare terms weigh more. */
  idf: number;
};
/** One row and the requested terms it contains, in the order they were requested. */
export type TermMatch<R, T> = { row: R; terms: T[] };
export type TermOptions<S extends LogicalSchema, F extends keyof S & string> = {
  /** Column that identifies one document when several rows describe the same one. */
  document?: Column<S> & { kind: "integer" | "bigint" | "text" };
  /** Text column whose values can be passed as where when searching. */
  filterBy?: Column<S, F> & { kind: "text" };
  /** Changes applied before comparing text. Rows keep their original text. */
  normalize?: Normalize;
  /** Default: bigram. */
  tokenize?: Tokenize;
};
/**
 * The largest usual search. It sizes the files and never limits a search: other searches give
 * the same rows but read more.
 */
export type TermAccess = {
  /** Terms looked up at once. Default 8. */
  termsPerQuery?: number;
  /**
   * Largest df of a term searched without where. Larger terms are split by the filterBy value.
   * Default 1: every term too large for one read is split. Requires filterBy.
   */
  unfilteredDf?: number;
  /**
   * Read the rows of the terms of a text while its dictionary entries are read, instead of
   * after them: one round trip less. Only for a text with at most termsPerQuery terms, where the
   * search uses nearly all of them. Terms split by the filterBy value are read ahead when
   * terms() is given the filter. Default false.
   */
  readAhead?: boolean;
};
export type TermWhere<S extends LogicalSchema, F extends keyof S & string> = {
  /** Several values match any of them. An empty list matches nothing. */
  where?: { [K in F]: NonNullable<Value<S[K]>> | readonly NonNullable<Value<S[K]>>[] };
};

export function checkAccess(access: TermAccess = {}, filterBy?: string) {
  checkSettings("access", access, ["termsPerQuery", "unfilteredDf", "readAhead"]);
  if (access.unfilteredDf !== undefined && !filterBy)
    throw Error("access.unfilteredDf requires filterBy");
  for (const name of ["termsPerQuery", "unfilteredDf"] as const) {
    const value = access[name];
    if (value !== undefined && !(Number.isSafeInteger(value) && value >= 1))
      throw Error(`access.${name} must be a positive integer`);
  }
  if (access.readAhead !== undefined && typeof access.readAhead !== "boolean")
    throw Error("access.readAhead must be true or false");
}

/** Term dictionary and postings shared by inverted() and contains(). */
export function termIndex<S extends LogicalSchema, F extends keyof S & string>(
  column: Column<S>,
  options: TermOptions<S, F> & { postingRows?: number | "auto"; order?: readonly string[] },
  { termsPerQuery = 8, unfilteredDf, readAhead = false }: TermAccess = {},
) {
  const { logical, name: key } = column;
  if (Object.keys(logical).some((k) => k.toLowerCase() === "g"))
    throw Error('Column "g" is reserved by the term index');
  if (options.postingRows && Object.keys(logical).some((k) => k.toLowerCase() === "sdb_rank"))
    throw Error('Column "sdb_rank" is reserved with postingRows');
  const { tokenize = "bigram", normalize } = options;
  const size = termSize(tokenize);
  const spell = normalizer(normalize);
  const filterBy = options.filterBy && columnName(logical, options.filterBy);
  const id = options.document && columnName(logical, options.document);
  checkAccess({ termsPerQuery, unfilteredDf }, filterBy);
  const names = (name: string) => termFiles(name, options);

  function filterValues(options?: TermWhere<S, F>) {
    checkOptions(options, ["where"]);
    const where = options?.where;
    if (where === undefined) return undefined;
    checkObject("where", where);
    const keys = Object.keys(where);
    if (!filterBy || keys.length !== 1 || keys[0] !== filterBy)
      throw invalid(filterBy ? "where accepts only " + filterBy : "where requires filterBy");
    const value = where[filterBy as F] as unknown;
    if (value == null) throw invalid("missing where value for " + filterBy);
    const values: unknown[] = Array.isArray(value) ? value : [value];
    const { kind } = logical[filterBy];
    if (!values.every((item) => valid(kind, item)))
      throw invalid(`where.${filterBy} must be ${kind}`);
    return new Set(values.map(String));
  }

  return {
    size,
    spell,
    filterValues,
    logical,
    features: filterBy ? { filtered: filteredReader } : {},
    tables(name: string): Record<string, Access> {
      const { dictionary, postings } = names(name);
      const balanced = options.postingRows === "auto" ? { balanced: true as const } : {};
      return {
        [dictionary]: {
          ...balanced,
          by: "key",
          key: "g",
          distinct: true,
          keysPerQuery: termsPerQuery,
          order: [],
          logical: options.postingRows
            ? { g: text(), df: bigint(), first_file: nullable(integer()) }
            : { g: text(), df: bigint(), idf: real() },
        },
        ...(options.postingRows &&
          filterBy && {
            [postings + ".filters"]: {
              ...balanced,
              by: "key" as const,
              key: "g",
              distinct: true,
              keysPerQuery: 1,
              order: [],
              list: "chunks",
              logical: { g: text(), chunks: list(integer()) },
            },
          }),
        [postings]: {
          ...balanced,
          by: "key",
          key: "g",
          // Rows repeat per term, so size this table from its own rows.
          keysPerQuery: 1,
          order: options.postingRows ? ["sdb_rank"] : [],
          ...(options.postingRows && { postings: { dictionary, rows: options.postingRows } }),
          logical: { g: text(), ...(options.postingRows && { sdb_rank: integer() }), ...logical },
          ...(filterBy &&
            !options.postingRows && {
              filterBy,
              blankValues: true,
              unfiltered: { table: dictionary, column: "df", max: unfilteredDf ?? 1 },
            }),
        },
      };
    },
    async prepare(name: string, { db, rows, documents, sizing }: PrepareContext) {
      const { prepareTerms } = await import("#sdb-inverted-build");
      const projection = Object.keys(logical);
      return prepareTerms(
        db,
        rows,
        {
          key,
          id,
          filterBy,
          projection,
          documents,
          normalize,
          size,
          sizing,
          postingRows: options.postingRows,
          order: options.order,
        },
        names(name),
      );
    },
    open(db: ReturnType<typeof open>, name: string, read: Read, stream: Read) {
      const { dictionary, postings } = names(name);
      type Posting = { g: string } & Row<S>;
      // Rows read ahead for the latest texts. A search that follows terms() takes them from here.
      const ahead = new Map<string, Promise<Posting[]>>();
      const keep = 64;
      const aheadKey = (term: string, values?: ReadonlySet<string>) =>
        values ? JSON.stringify([term, ...[...values].sort()]) : term;
      return {
        /**
         * The terms of a text that are in the index. With readAhead, where names the filter the
         * search will use, so that terms split by it are read ahead too.
         */
        async terms(input: string, options?: TermWhere<S, F>): Promise<Term[]> {
          type Entry = { g: string; df: number | bigint; idf: number };
          checkKey(key, "text", input);
          const values = filterValues(options);
          const tokens = termsOf(spell(input), size);
          const distinct = new Set(tokens);
          // A longer text has terms the search will not use, and their rows would be read for nothing.
          if (readAhead && distinct.size <= termsPerQuery) {
            for (const token of distinct) {
              const split = db.split(postings, token);
              if (split && !values?.size) continue;
              const key = aheadKey(token, split ? values : undefined);
              if (ahead.has(key)) continue;
              const pending = db.get<Posting>(stream, postings, token, split ? values : undefined);
              // A failed read is tried again by the search that needs it.
              pending.catch(() => ahead.delete(key));
              ahead.set(key, pending);
              if (ahead.size > keep) ahead.delete(ahead.keys().next().value!);
            }
          }
          const entries = await db.getMany<Entry>(read, dictionary, tokens);
          return entries.map(({ g, df, idf }) => ({ text: g, df: Number(df), idf }));
        },
        batchRows: options.postingRows === "auto" ? db.postingRows(postings) : options.postingRows,
        /**
         * Terms that every match contains, or none if one of them is not in the index. The caller
         * checks the text of each row, so any of the terms is enough.
         */
        async candidates(input: string) {
          checkKey(key, "text", input);
          const all = termsOf(spell(input), size);
          const tokens =
            options.postingRows === "auto" ? db.within(dictionary, all, filesAtOnce) : all;
          type Entry = { g: string; df: number | bigint; first_file?: number | null };
          const entries = await db.getMany<Entry>(read, dictionary, tokens);
          if (entries.length < tokens.length) return [];
          // A list within one batch is one file, so no other list saves a round trip. Otherwise the
          // files left out may have a term that is rarer than all of these.
          if (tokens.length < all.length) {
            const batch = db.postingRows(postings);
            if (entries.every(({ df }) => Number(df) > batch)) {
              const rest = all.filter((term) => !tokens.includes(term));
              const more = await db.getMany<Entry>(read, dictionary, rest);
              if (more.length < new Set(rest).size) return [];
              entries.push(...more);
            }
          }
          return entries.map(({ g, df, first_file }) => ({
            text: g,
            df: Number(df),
            firstFile: first_file ?? undefined,
          }));
        },
        /** Skip chunks that contain none of the requested filter values. */
        async matchingChunks(term: string, values: Set<string>) {
          const keys = [...values].map((value) => term + ":" + value);
          const groups = await db.getMany<{ chunks: number[] }>(read, postings + ".filters", keys);
          return [...new Set(groups.flatMap((row) => row.chunks))].sort((a, b) => a - b);
        },
        /** Rows with one term, as many times as the source has them. */
        async rows(term: string, filter?: TermWhere<S, F>, file?: number): Promise<Row<S>[]> {
          const values = filterValues(filter);
          if (values && !values.size) return [];
          const key = readAhead && aheadKey(term, db.split(postings, term) ? values : undefined);
          const early = key ? await ahead.get(key)?.catch(() => undefined) : undefined;
          const found = file !== undefined
            ? await db.posting<Posting>(stream, postings, term, file)
            : early ?? (await db.get<Posting>(stream, postings, term, values));
          // Partitioned writes can reorder rows within a file.
          if (options.postingRows) {
            const ranked = found as (Posting & { sdb_rank: number })[];
            return ranked
              .filter((row) => !values || values.has(row[filterBy!] as string))
              .sort((a, b) => a.sdb_rank - b.sdb_rank)
              .map(({ g: _, sdb_rank, ...row }) => copyRow(row) as unknown as Row<S>);
          }
          return found
            .filter((row) => !values || values.has(row[filterBy!] as string))
            .map(({ g: _, ...row }) => copyRow(row) as unknown as Row<S>);
        },
      };
    },
  };
}

/**
 * Terms of a text column and the rows that contain them. The caller picks the terms to read and
 * ranks the rows.
 */
export function inverted<
  S extends LogicalSchema,
  F extends keyof S & string = never,
  C extends Column<S> & { kind: "text" } = Column<S> & { kind: "text" },
>(column: C & Column<S>, options: TermOptions<NoInfer<S>, F> & { access?: TermAccess } = {}) {
  const {
    size: _size,
    spell: _spell,
    open: openTerms,
    filterValues,
    ...index
  } = termIndex<S, F>(column, options, options.access);
  return {
    ...index,
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream: Read = read) {
      const { terms, rows } = openTerms(db, name, read, stream);
      return {
        /** Terms of the text that the index knows. The client keeps the files it read. */
        terms,
        /** Rows with at least one of the terms. Equal rows are returned once. */
        async matches<T extends { text: string }>(
          selected: readonly T[],
          options?: TermWhere<S, F>,
        ): Promise<TermMatch<Row<S>, T>[]> {
          if (!Array.isArray(selected)) throw invalid("matches() expects a list of terms");
          if (selected.some((term) => typeof term?.text !== "string"))
            throw invalid("matches() expects terms, such as those of terms()");
          // Without a term, nothing else would look at the options.
          filterValues(options);
          const unique = [...new Map(selected.map((term) => [term.text, term])).values()];
          const groups = await Promise.all(unique.map((term) => rows(term.text, options)));
          const hits = new Map<string, TermMatch<Row<S>, T>>();
          groups.forEach((group, i) => {
            for (const row of group) {
              const id = JSON.stringify(row, (_, v) => (typeof v === "bigint" ? String(v) : v));
              const hit = hits.get(id);
              if (!hit) hits.set(id, { row, terms: [unique[i]] });
              else if (hit.terms.at(-1) !== unique[i]) hit.terms.push(unique[i]);
            }
          });
          return [...hits.values()];
        },
      };
    },
  };
}
