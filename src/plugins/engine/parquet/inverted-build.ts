import { batchRows, fit } from "./planner/balance.js";
import { DuckDBScalarFunction, VARCHAR, type DuckDBConnection } from "@duckdb/node-api";
import { normalizer, type Normalize } from "../../../core/normalize.js";
import { quoted } from "../../../core/names.js";

type TermSource = {
  sizing?: import("./prepare.js").BatchSizing;
  key: string;
  id?: string;
  filterBy?: string;
  documents?: number;
  projection?: readonly string[];
  normalize?: Normalize;
  /** Characters per term. */
  size: number;
  postingRows?: number | "auto";
  order?: readonly string[];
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

/** Adds the normalized text of a column, by which a prefix search sorts and finds rows. */
export async function prepareKey(
  db: DuckDBConnection,
  source: string,
  options: { column: string; key: string; projection: readonly string[]; normalize: Normalize },
  name: string,
) {
  const { column, key, projection, normalize } = options;
  const empty = await db.runAndReadAll(
    `SELECT 1 FROM ${quoted(source)} WHERE ${quoted(column)} IS NULL LIMIT 1`,
  );
  if (empty.currentRowCount)
    throw Error(
      `null prefix key ${name}.${column}. Filter out NULL keys or supply a non-null value.`,
    );
  const spelled = `${registerNormalizer(db, normalize)}(${quoted(column)})`;
  await db.run(`CREATE OR REPLACE TEMP TABLE ${quoted(name)} AS
    SELECT ${spelled} AS ${quoted(key)}, ${projection.map(quoted).join(", ")} FROM ${quoted(source)}`);
  return { [name]: name };
}

// source is a materialized relation in the current connection. The input must stay
// pinned until both views have been written. Keep the wide postings out of JS.
export async function prepareTerms(
  db: DuckDBConnection,
  source: string,
  options: TermSource,
  names: { dictionary: string; postings: string },
) {
  const quote = quoted;
  const key = quote(options.key);
  const id = options.id && quote(options.id);
  const filter = options.filterBy && quote(options.filterBy);
  const { documents, projection, size } = options;
  if (documents !== undefined && (!Number.isSafeInteger(documents) || documents < 0))
    throw Error("invalid document count");
  const fields = projection?.map(quote);
  if (fields && ![key, id, filter].every((name) => !name || fields.includes(name)))
    throw Error("missing term column");
  const dictionary = quote(names.dictionary);
  const postings = quote(names.postings);
  if (dictionary === postings) throw Error("duplicate table name");
  const total = documents ?? `(SELECT count(${id ? "DISTINCT " + id : "*"}) FROM ${quote(source)})`;
  const normalize = options.normalize?.length && registerNormalizer(db, options.normalize);
  const text = normalize ? `${normalize}(${key})` : key;
  // Keep one list per source row. Both consumers share it only within this pass.
  const staged = quote("__sdb_tokens_" + names.dictionary);
  const order = options.order?.length ? "ORDER BY " + options.order.join(", ") : "";
  const seq = options.postingRows ? `, row_number() OVER (${order}) AS seq` : "";
  await db.run(`CREATE OR REPLACE TEMP TABLE ${staged} AS
    SELECT payload${options.postingRows ? ", seq" : ""}, CASE WHEN length(text) BETWEEN 1 AND ${size - 1} THEN [text]
    ELSE list_distinct([substr(text, i, ${size}) FOR i IN range(1, length(text) - ${size - 2})]) END AS tokens
    FROM (SELECT struct_pack(*columns(*)) AS payload, ${text} AS text${seq}
      FROM (SELECT ${fields?.join(", ") ?? "*"} FROM ${quote(source)}))`);

  // Tokens are distinct within a row. With an id, DF counts each document once, while the postings retain every source row.
  await db.run(`CREATE OR REPLACE TEMP TABLE ${dictionary} AS
    WITH counts AS (
      SELECT g, count(${id ? "DISTINCT doc" : "*"}) AS df
      FROM (SELECT unnest(tokens) AS g${id ? `, payload.${id} AS doc` : ""} FROM ${staged})
      GROUP BY g
    )
    SELECT g, df, ${options.postingRows ? "NULL::INTEGER AS first_file" : `ln(${total} / df) AS idf`}
    FROM counts ORDER BY g`);
  let batch = options.postingRows;
  if (batch === "auto") {
    const sizing = options.sizing;
    if (!sizing) throw Error("missing posting budget");
    // Sample across the table to avoid a clustered prefix. A dedicated batch
    // repeats one key, so use one representative bigram and include the footer.
    const path = (sizing.temp + "/posting-sample.parquet").replaceAll("'", "''");
    let fallback = 64;
    const fitted = await fit(async (rows) => {
      const sample = await db.runAndReadAll(`copy (
        select '0:ab' as g, (row_number() over (order by seq) - 1)::integer as sdb_rank, payload.*
        from (select seq, payload from ${staged} order by hash(seq), seq limit ${rows})
        order by sdb_rank
      ) to '${path}' (format parquet, parquet_version v2, compression zstd, return_stats)`);
      const stats = sample.getRowObjects()[0];
      const bytes = Number(stats.file_size_bytes);
      const count = Number(stats.count);
      // With at most 64 rows the two probes coincide. Keep the earlier
      // single-sample safety margin when the full batch risks exceeding the limit.
      if (rows === 64 && bytes > sizing.targetBytes / 2) {
        const target = Math.max(1, (sizing.targetBytes * count) / (10 * bytes));
        fallback = 2 ** Math.floor(Math.log2(target));
      }
      return { bytes, rows: count };
    });
    // Leave half of the read limit for rows that are larger than the sample.
    batch = fitted ? batchRows(fitted, sizing.targetBytes / 2) : fallback;
    const budget = sizing.files;
    while (batch < 2 ** 30) {
      const demand = await db.runAndReadAll(`select sum(1 + (df - 1) // ${batch})
        from ${dictionary} where df > ${batch}`);
      if (Number(demand.value(0, 0)) <= budget) break;
      batch *= 2;
    }
    sizing.sizes[names.postings] = batch;
  }
  if (batch) {
    // Number before expanding the tokens so the same order applies to every term.
    // Materialize once: the writer may scan the postings several times.
    await db.run(`CREATE OR REPLACE TEMP TABLE ${postings} AS
      SELECT (idx // ${batch}) || ':' || term AS g,
        (idx % ${batch})::INTEGER AS sdb_rank, payload.*
      FROM (
        SELECT *, row_number() OVER (PARTITION BY term ORDER BY seq) - 1 AS idx
        FROM (SELECT unnest(tokens) AS term, payload, seq FROM ${staged})
      )`);
    if (filter) {
      // Only terms spanning multiple chunks need a filter directory.
      const directory = names.postings + ".filters";
      await db.run(`CREATE OR REPLACE TEMP TABLE ${quote(directory)} AS
        SELECT term || ':' || category AS g, list(DISTINCT chunk ORDER BY chunk) AS chunks
        FROM (
          SELECT substr(g, strpos(g, ':') + 1) AS term,
            split_part(g, ':', 1)::INTEGER AS chunk, ${filter} AS category
          FROM ${postings}
        ) p JOIN ${dictionary} d ON p.term = d.g
        WHERE d.df > ${batch} AND category IS NOT NULL
          AND length(term) = ${size}
        GROUP BY 1`);
      return {
        [names.dictionary]: names.dictionary,
        [names.postings]: names.postings,
        [directory]: directory,
      };
    }
  } else {
    await db.run(`CREATE OR REPLACE TEMP VIEW ${postings} AS
      SELECT unnest(tokens) AS g, payload.* FROM ${staged}`);
  }
  return Object.fromEntries([names.dictionary, names.postings].map((name) => [name, name]));
}

/**
 * One row for each term, with lists of the rows that have it, in the order of the source: their
 * numbers, how many times each has the term, all the places, and the selected columns.
 */
export async function preparePlaces(
  db: DuckDBConnection,
  source: string,
  options: {
    key: string;
    projection: readonly string[];
    order: readonly string[];
    normalize?: Normalize;
    size: number;
    names: { row: string; count: string; place: string };
  },
  name: string,
) {
  const { key, projection, size } = options;
  const row = quoted(options.names.row);
  const count = quoted(options.names.count);
  const place = quoted(options.names.place);
  const fields = projection.map(quoted);
  const normalize = options.normalize?.length && registerNormalizer(db, options.normalize);
  const text = normalize ? `${normalize}(${quoted(key)})` : quoted(key);
  const staged = quoted("__sdb_texts_" + name);
  // The order can use any column, so the first number needs a name that no column has.
  const taken = (await db.runAndReadAll(`SELECT * FROM ${quoted(source)} LIMIT 0`))
    .columnNames()
    .map((column) => column.toLowerCase());
  let given = "sdb_given";
  while (taken.includes(given)) given += "_";
  // Number the rows once, in the order of the results. Rows that are equal in it keep their order.
  // The text is called g until the terms are, because no selected column can have that name.
  await db.run(`CREATE OR REPLACE TEMP TABLE ${staged} AS
    SELECT ${text} AS g, (row_number() OVER (ORDER BY ${[...options.order, given].join(", ")}) - 1)::INTEGER
      AS ${row}, ${fields.join(", ")}
    FROM (SELECT *, row_number() OVER () AS ${given} FROM ${quoted(source)})`);
  const lists = fields.map((field) => `list(t.${field} ORDER BY p.${row}) AS ${field}`);
  await db.run(`CREATE OR REPLACE TEMP TABLE ${quoted(name)} AS
    SELECT p.g, list(p.${row} ORDER BY p.${row}) AS ${row},
      list(len(p.${place})::INTEGER ORDER BY p.${row}) AS ${count},
      flatten(list(p.${place} ORDER BY p.${row})) AS ${place}, ${lists.join(", ")}
    FROM (
      SELECT substr(g, ${place} + 1, ${size}) AS g, ${row}, list(${place} ORDER BY ${place}) AS ${place}
      FROM (SELECT g, ${row}, unnest(range(length(g) - ${size - 1}))::INTEGER AS ${place} FROM ${staged})
      GROUP BY ALL
    ) p JOIN ${staged} t ON t.${row} = p.${row}
    GROUP BY p.g`);
  return name;
}
