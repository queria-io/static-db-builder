import type { DuckDBConnection } from "@duckdb/node-api";
import { rm } from "node:fs/promises";
import { quoted } from "../../../../core/names.js";
import { filteredTable } from "./reader.js";
import type { Tables } from "./plan.js";

// Probe single-key Parquet files with the same projection, order and compression.
// Keep globally searchable lists contiguous even if they need their own file.
export async function splitFiltered(
  db: DuckDBConnection,
  name: string,
  t: Tables[string],
  prepared: Record<string, string>,
  temp: string,
  limit: number,
  postingCodec: string,
) {
  if (t.kind !== "hash" || !t.filterBy || !t.unfiltered) throw Error("missing filter access");
  const q = quoted;
  const input = q(prepared[name]),
    key = q(t.key),
    scope = t.unfiltered;
  if (!Number.isSafeInteger(scope.max) || scope.max < 1) throw Error("invalid unfiltered limit");
  const sub = filteredTable(name);
  const ids = q("__ids_" + name),
    big = q("__big_" + name);
  const dir = temp + "/probe";
  const rows = await db.runAndReadAll("select * from " + input + " limit 0");
  // Skip tiny lists. Allow for Parquet schema, statistics and encoding overhead.
  const overhead = 4096 + rows.columnNames().reduce((n, c) => n + 1024 + 8 * c.length, 0);
  await db.run(`create or replace temp table ${ids} as
    select ${key},row_number() over(order by ${key})::int as __slot
    from (select ${key},octet_length(encode(to_json(struct_pack(*columns(*))))) as __bytes from ${input})
    group by ${key} having sum(__bytes * 2 + 32) + ${overhead} > ${limit}`);
  const large = new Map<number, number>();
  try {
    const stats =
      await db.runAndReadAll(`copy (select p.*,d.__slot from ${input} p join ${ids} d using(${key})
      order by ${["__slot", ...t.order].join(",")}) to '${dir.replaceAll("'", "''")}'
      (format parquet, compression ${postingCodec}, partition_by(__slot), return_stats)`);
    for (const row of stats.getRowObjects()) {
      const slot = Number(String(row.filename).match(/__slot=(\d+)\//)?.[1]);
      if (!slot) throw Error("invalid probe path");
      if (Number(row.file_size_bytes) > limit) large.set(slot, Number(row.file_size_bytes));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await db.run(`create or replace temp table ${big} as select ${key},__slot,
    d.${q(scope.column)} > ${scope.max} as scoped from ${ids} join ${q(scope.table)} d using(${key})
    where __slot in (${[...large.keys()].join(",") || "null"})`);
  const cold = q("__base_" + name);
  await db.run(`create or replace temp view ${cold} as select p.* from ${input} p anti join
      (select * from ${big} where scoped) using(${key});
    create or replace temp view ${q(sub)} as select __slot as __sdb_group,p.* from ${input} p join ${big} using(${key}) where scoped`);
  prepared[name] = "__base_" + name;
  prepared[sub] = sub;
  const routes: Record<string, number> = Object.create(null),
    whole: string[] = [];
  let largest = 0;
  let bytes = 0;
  for (const [k, n, scoped] of (
    await db.runAndReadAll(`select * from ${big} order by __slot`)
  ).getRows()) {
    if (scoped) {
      routes[String(k)] = Number(n);
      const size = large.get(Number(n))!;
      bytes += size;
      largest = Math.max(largest, size);
    } else whole.push(String(k));
  }
  return { routes, whole, sub, stats: { bytes, largest } };
}
