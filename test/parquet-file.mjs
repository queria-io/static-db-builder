import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";

export const labelColumns = [["label", "BYTE_ARRAY", "UTF8", "OPTIONAL"]];

/** A Parquet file with one text column named label, made `extra` bytes longer without changing its rows. */
export async function labelFile(values, extra = 0) {
  const dir = await mkdtemp(join(tmpdir(), "sdb-parquet-"));
  const db = await (await DuckDBInstance.create()).connect();
  try {
    const rows = values.length
      ? "values " + values.map((v) => `('${v.replaceAll("'", "''")}')`).join(",")
      : "select '' where false";
    const path = join(dir, "x.parquet");
    await db.run(`copy (select * from (${rows}) t(label)) to '${path}' (format parquet)`);
    const file = await readFile(path);
    // Every offset counts from the start of the file, so bytes before the footer move nothing.
    const footer = file.length - 8 - file.readUInt32LE(file.length - 8);
    return Buffer.concat([file.subarray(0, footer), Buffer.alloc(extra), file.subarray(footer)]);
  } finally {
    db.closeSync();
    await rm(dir, { recursive: true, force: true });
  }
}
