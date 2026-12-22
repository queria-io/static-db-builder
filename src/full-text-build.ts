import type { DuckDBConnection } from "@duckdb/node-api";
import { identifier } from "./planner/layout.js";

type TextSource = {
  key: string;
  id?: string;
  filterBy?: string;
  documents?: number;
  projection?: readonly string[];
};

// source is a materialized relation in the current connection. The input must stay
// pinned until both views have been written. Keep the wide postings out of JS.
export async function prepareText(
  db: DuckDBConnection,
  source: string,
  options: TextSource,
  names: { dictionary: string; postings: string },
) {
  identifier(source);
  const quote = (name: string) => '"' + identifier(name) + '"';
  const key = quote(options.key);
  const id = options.id && quote(options.id);
  const filter = options.filterBy && quote(options.filterBy);
  const { documents, projection } = options;
  if (documents !== undefined && (!Number.isSafeInteger(documents) || documents < 0))
    throw Error("invalid document count");
  const fields = projection?.map(quote);
  if (fields && ![key, id, filter].every((name) => !name || fields.includes(name)))
    throw Error("missing full-text column");
  const dictionary = quote(names.dictionary);
  const postings = quote(names.postings);
  if (dictionary === postings) throw Error("duplicate table name");
  const total = documents ?? `(SELECT count(${id ? "DISTINCT " + id : "*"}) FROM "${source}")`;
  // Keep one list per source row. Both consumers share it only within this pass.
  const staged = quote("__sdb_tokens_" + names.dictionary);
  await db.run(`CREATE OR REPLACE TEMP TABLE ${staged} AS
    SELECT struct_pack(*columns(*)) AS payload, CASE WHEN length(${key}) = 1 THEN [${key}]
    ELSE list_distinct([substr(${key}, i, 2) FOR i IN range(1, length(${key}))]) END AS tokens
    FROM (SELECT ${fields?.join(", ") ?? "*"} FROM "${source}")`);

  // Tokens are distinct within a row. With an id, DF counts each document once, while the postings retain every source row.
  await db.run(`CREATE OR REPLACE TEMP TABLE ${dictionary} AS
    WITH counts AS (
      SELECT g, count(${id ? "DISTINCT doc" : "*"}) AS df
      FROM (SELECT unnest(tokens) AS g${id ? `, payload.${id} AS doc` : ""} FROM ${staged})
      GROUP BY g
    )
    SELECT g, df, ln(${total} / df) AS idf
    FROM counts ORDER BY g`);
  await db.run(`CREATE OR REPLACE TEMP VIEW ${postings} AS
    SELECT unnest(tokens) AS g, payload.* FROM ${staged}`);
  return Object.fromEntries([names.dictionary, names.postings].map((name) => [name, name]));
}
