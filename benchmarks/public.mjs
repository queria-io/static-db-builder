import { DuckDBInstance } from "@duckdb/node-api";
import { resolve } from "node:path";

export default async function workloads() {
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    const cases = [];
    for (const [name, sql, terms] of [
      ["moma", "select ObjectID as id, Title as title from read_csv(?, all_varchar=true) where Title is not null",
        ["the", "of", "in", "untitled", "portrait", "new york", "study", "blue", "landscape", "zzzzzz"]],
      ["aozora", 'select "作品ID" as id, min("作品名") as title from read_csv(?, all_varchar=true) group by 1',
        ["の話", "こと", "日本", "東京", "先生", "少年", "小説", "生活", "について", "該当なし"]],
    ]) {
      const file = resolve(import.meta.dirname, "../site/demo", name + ".csv");
      const rows = await db.runAndReadAll(
        "select title from (" + sql + ") where title is not null order by md5(id), id, title limit 10000", [file]);
      cases.push({ name, terms, titles: rows.getRows().map(([title]) => title) });
    }
    return cases;
  } finally {
    db.closeSync();
    instance.closeSync();
  }
}
