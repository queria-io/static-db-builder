import { join } from "node:path";
import type { SeparateOutput } from "../../../core/engine.js";
import { quote } from "../../../core/json-row.js";
import type { LogicalSchema } from "../../../core/logical.js";
import type { Layout, Stored } from "./client.js";

/** SQLite types of the columns the engine can store. */
const types: Record<string, string> = {
  integer: "integer",
  bigint: "bigint",
  text: "varchar",
  real: "double",
  boolean: "boolean",
};

let attached = 0;

/** Writes the rows as one table of a SQLite file, with an index for each list of columns. */
export async function writeDatabase(
  { db, rows, out, limits }: SeparateOutput,
  logical: LogicalSchema,
  { table, indexes }: Stored,
): Promise<Layout> {
  if (!limits.range)
    throw Error("The sqlite engine needs a host that serves parts of a file, such as objectStorage()");
  for (const [name, { kind }] of Object.entries(logical))
    if (!Object.hasOwn(types, kind))
      throw Error(`${table}.${name} is ${kind}, which the sqlite engine cannot store. Leave it out with select`);
  const columns = Object.entries(logical).map(
    ([name, { kind }]) => `${quote(name)}::${types[kind]} as ${quote(name)}`,
  );
  const file = join(out, "data.sqlite");
  const alias = `sdb_sqlite_${attached++}`;
  await db.run("install sqlite; load sqlite");
  await db.run(`attach '${file.replaceAll("'", "''")}' as ${alias} (type sqlite)`);
  try {
    // The order of the rows decides the bytes of the file, so it must not depend on the source.
    // Rows are stored in the order of the first index, so the rows that a query on it returns are
    // next to each other in the file.
    const order = [...(indexes[0] ?? []), ...Object.keys(logical)].map(quote).join(", ");
    await db.run(
      `create table ${alias}.${quote(table)} as select * from (select ${columns.join(", ")} from ${rows}) order by ${order}`,
    );
    for (const [i, index] of indexes.entries())
      await db.run(
        `create index ${quote(`${table}_${i}`)} on ${alias}.main.${quote(table)} (${index.map(quote).join(", ")})`,
      );
  } finally {
    await db.run(`detach ${alias}`);
  }
  const [[bytes]] = (
    await db.runAndReadAll(`select size from read_blob('${file.replaceAll("'", "''")}')`)
  ).getRows();
  if (Number(bytes) > limits.maxFile)
    throw Error(`${table}: the SQLite file is ${bytes} bytes, more than one file of the host holds`);
  return { bytes: Number(bytes) };
}
