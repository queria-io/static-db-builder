import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Description, Document, Output } from "./articles.js";

export async function documents({ db, rows }: Output, { fields, filterBy, select }: Description) {
  const columns = [...new Set([...fields, ...filterBy, ...select])];
  const sql = columns.map((key) => '"' + key + '"').join(", ");
  const result = await db.runAndReadAll("select " + sql + " from " + rows);
  const data = result.getRowObjects() as Document[];
  for (const row of data) {
    for (const name of columns)
      if (typeof row[name] !== "string") throw Error("Invalid text column " + name);
  }
  return data;
}

export async function writeRows(out: string, data: Document[]) {
  await writeFile(join(out, "rows.json"), JSON.stringify(data));
}
export async function writeJson(ctx: Output, spec: Description) {
  await writeRows(ctx.out, await documents(ctx, spec));
}
