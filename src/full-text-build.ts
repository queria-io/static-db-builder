import { DuckDBScalarFunction, VARCHAR, type DuckDBConnection } from "@duckdb/node-api";
import { normalizer, type Normalize } from "./normalize.js";
import { identifier } from "./planner/layout.js";

type TextSource = {
  key: string;
  id?: string;
  filterBy?: string;
  documents?: number;
  projection?: readonly string[];
  normalize?: Normalize;
};

// DuckDB has no NFKC function. Running the client's own function keeps both sides equal.
const registered = new WeakMap<DuckDBConnection, Set<string>>();
function registerNormalizer(db: DuckDBConnection, steps: Normalize) {
  const name = ["sdb_normalize", ...steps].join("_");
  const names = registered.get(db) ?? new Set();
  registered.set(db, names);
  if (names.has(name)) return name;
  names.add(name);
  const normalize = normalizer(steps);
  db.registerScalarFunction(
    DuckDBScalarFunction.create({
      name,
      parameterTypes: [VARCHAR],
      returnType: VARCHAR,
      mainFunction(_info, input, output) {
        const texts = input.getColumnVector(0);
        for (let i = 0; i < input.rowCount; i++) {
          const text = texts.getItem(i);
          output.setItem(i, text === null ? null : normalize(String(text)));
        }
        output.flush();
      },
    }),
  );
  return name;
}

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
  const normalize = options.normalize?.length && registerNormalizer(db, options.normalize);
  const spelled = '"__sdb_text"';
  const text = normalize ? spelled : key;
  const columns = normalize ? `* EXCLUDE (${spelled})` : "*";
  const extra = normalize ? `, ${normalize}(${key}) AS ${spelled}` : "";
  // Keep one list per source row. Both consumers share it only within this pass.
  const staged = quote("__sdb_tokens_" + names.dictionary);
  await db.run(`CREATE OR REPLACE TEMP TABLE ${staged} AS
    SELECT struct_pack(*columns(${columns})) AS payload, CASE WHEN length(${text}) = 1 THEN [${text}]
    ELSE list_distinct([substr(${text}, i, 2) FOR i IN range(1, length(${text}))]) END AS tokens
    FROM (SELECT ${fields?.join(", ") ?? "*"}${extra} FROM "${source}")`);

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
