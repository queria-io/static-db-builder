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
    return (await db.runAndReadAll(sql, [file])).getRows().map(([title, category, ...more]) =>
      ({ title, ...(category != null && { category }), ...(more.length && { more: more.map((value) => value ?? "") }) }));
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
const titles = (wiki) => select(`select replace(page_title, '_', ' '), null
  from read_csv(?, delim='\\t', header=true, quote='', escape='', all_varchar=true)
  qualify row_number() over (order by md5(page_title), page_title) <= ${sample} order by page_title`, data(wiki + "-titles.tsv"));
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
  // For the second study. The sets below that the first study had seen are development sets for it.
  second: {
    // Japanese addresses: prefecture, city and town, in the order of the postal codes.
    postal: () => select(`select column06 || column07 || column08, null from (
        select *, row_number() over () as i from read_csv(?, header=false, all_varchar=true))
      qualify row_number() over (order by md5(column06 || column07 || column08 || i), i) <= ${sample} order by i`, data("utf_ken_all.csv")),
    airports: () => select(`select name, null from read_csv(?, all_varchar=true) where name is not null
      qualify row_number() over (order by md5(id), id) <= ${sample} order by id::bigint`, data("airports.csv")),
  },
  // Not read until SIZING-PLAN.md was committed.
  holdout: {
    // Japanese addresses of another publisher: prefecture, city, town and smaller section.
    addresses: () => select(`select a, null from (select concat_ws('', "都道府県名", "市区町村名", "大字町丁目名", "小字・通称名") as a,
        row_number() over () as i from read_csv(?, all_varchar=true))
      qualify row_number() over (order by md5(a || i), i) <= ${sample} order by i`, data("japanese-addresses.csv")),
    // Chinese article titles, which have more distinct pairs than Japanese ones.
    zhwiki: () => titles("zhwiki"),
    dewiki: () => titles("dewiki"),
    // Titles of artworks with their medium as a filter.
    tate: () => select(`select title, medium from read_csv(?, all_varchar=true) where title is not null and medium is not null
      qualify row_number() over (order by md5(id), id) <= ${sample} order by id::bigint`, data("tate.csv")),
    // Short names without spaces, by downloads.
    pypi: () => select(`select project, null from (select unnest(rows, recursive := true) from read_json(?))
      order by download_count desc, project limit ${sample}`, data("pypi.json")),
  },
  // For the third study: tables with more columns, from the publishers above.
  wide: {
    tatewide: () => select(`select title, medium, artist, "artistRole", "dateText", "creditLine", year, dimensions, "thumbnailUrl", url
      from read_csv(?, all_varchar=true) where title is not null and medium is not null
      qualify row_number() over (order by md5(id), id) <= 15000 order by id::bigint`, data("tate.csv")),
    momawide: () => select(`select Title, Department, Artist, ArtistBio, Date, Medium, Dimensions, CreditLine, Classification, URL
      from read_csv(?, all_varchar=true) where Title is not null and Department is not null
      qualify row_number() over (order by md5(ObjectID), ObjectID) <= 15000 order by ObjectID::bigint`, demo("moma")),
    airportswide: () => select(`select name, null, ident, type, latitude_deg, longitude_deg, elevation_ft, iso_country, iso_region, municipality
      from read_csv(?, all_varchar=true) where name is not null
      qualify row_number() over (order by md5(id), id) <= ${sample} order by id::bigint`, data("airports.csv")),
  },
  // For the third study. Not read until TRIPS-PLAN.md was committed.
  unseen: {
    // Korean and Russian article titles.
    kowiki: () => titles("kowiki"),
    ruwiki: () => titles("ruwiki"),
    // French streets with their town, without house numbers.
    streets: () => select(`select distinct nom_voie || ', ' || nom_commune as title, null
      from read_csv(?, delim=';', header=true, all_varchar=true) where nom_voie is not null and nom_commune is not null
      qualify row_number() over (order by md5(title), title) <= ${sample} order by title`, data("adresses-35.csv")),
    // Two museums with ten columns or more. The first has the department as a filter.
    met: () => select(`select Title, Department, "Object Name", Culture, Period, "Artist Display Name", "Artist Display Bio",
        "Object Date", Medium, Dimensions, "Credit Line", Classification, "Link Resource"
      from read_csv(?, all_varchar=true) where Title is not null and Department is not null
      qualify row_number() over (order by md5("Object ID"), "Object ID") <= 15000 order by "Object ID"::bigint`, data("MetObjects.csv")),
    nga: () => select(`select title, null, accessionnum, displaydate, medium, dimensions, attributioninverted, attribution, creditline, classification
      from read_csv(?, all_varchar=true) where title is not null
      qualify row_number() over (order by md5(objectid), objectid) <= 15000 order by objectid::bigint`, data("nga-objects.csv")),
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
