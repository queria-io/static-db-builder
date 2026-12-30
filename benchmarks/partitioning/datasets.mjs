// "development" chose the rules. "final" was not read until the plan was committed.
import { DuckDBInstance } from "@duckdb/node-api";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { random } from "./queries.mjs";

const demo = (name) => resolve(import.meta.dirname, "../../site/demo", name + ".csv");
const data = (name) => resolve(import.meta.dirname, "data", name);

async function select(sql, file) {
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    return (await db.runAndReadAll(sql, [file])).getRows().map(([title, category]) =>
      ({ title, ...(category != null && { category }) }));
  } finally {
    db.closeSync();
    instance.closeSync();
  }
}

// Matches spread evenly, only at the front and only at the end, with equal counts.
function synthetic() {
  const next = random(7);
  const n = 20000;
  return Array.from({ length: n }, (_, i) => ({
    title: ["item", "lamp" + (next() < 0.05 ? "post" : ""), "door" + (i < n * 0.05 ? "bell" : ""),
      "wind" + (i >= n * 0.95 ? "mill" : ""), i].join(" "),
  }));
}

const sample = 40000;
export const datasets = {
  development: {
    synthetic: async () => synthetic(),
    moma: () => select(`select Title, null from read_csv(?, all_varchar=true) where Title is not null
      qualify row_number() over (order by md5(ObjectID), ObjectID) <= ${sample} order by ObjectID::bigint`, demo("moma")),
    // The same collection with its department as a filter.
    departments: () => select(`select Title, Department from read_csv(?, all_varchar=true) where Title is not null
      and Department is not null qualify row_number() over (order by md5(ObjectID), ObjectID) <= 10000
      order by ObjectID::bigint`, demo("moma")),
    aozora: () => select(`select min("作品名"), null from read_csv(?, all_varchar=true) group by "作品ID" order by "作品ID"`, demo("aozora")),
  },
  final: {
    // Book titles in the order of their numbers, with their language as a filter.
    gutenberg: () => select(`select Title, Language from read_csv(?, all_varchar=true) where Title is not null
      qualify row_number() over (order by md5("Text#"), "Text#") <= ${sample} order by "Text#"::bigint`, data("pg_catalog.csv")),
    // Article titles in alphabetical order, so titles that start alike are next to each other.
    jawiki: () => select(`select replace(page_title, '_', ' '), null
      from read_csv(?, delim='\\t', header=true, quote='', escape='', all_varchar=true)
      qualify row_number() over (order by md5(page_title), page_title) <= ${sample} order by page_title`, data("jawiki-titles.tsv")),
    // Place names in many languages, by population.
    geonames: () => select(`select column01, null from read_csv(?, delim='\\t', header=false, quote='', escape='', all_varchar=true)
      qualify row_number() over (order by md5(column00), column00) <= ${sample} order by column14::bigint desc, column00::bigint`, data("cities500.txt")),
  },
};

export const digest = (rows) => createHash("sha256").update(JSON.stringify(rows)).digest("hex");
