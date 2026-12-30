// The posting lists of a title column, the way contains() builds them, and the real sizes of the
// Parquet files that hold parts of them.
import { DuckDBInstance } from "@duckdb/node-api";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash } from "../../dist/plugins/engine/parquet/planner/layout.js";
import { termsOf } from "../../dist/plugins/engine/parquet/terms.js";

export const normalize = (value) => value.normalize("NFKC").toLowerCase();

/** Rows are { title, category? } in index order. Ids are 1, 2, 3 ... */
export async function openIndex(rows) {
  const texts = rows.map((row) => normalize(row.title));
  const lists = new Map();
  texts.forEach((text, i) => {
    for (const term of termsOf(text, 2)) lists.get(term)?.push(i) ?? lists.set(term, [i]);
  });
  const names = [...lists.keys()];
  const number = new Map(names.map((name, i) => [name, i]));
  const dir = await mkdtemp(join(tmpdir(), "sdb-partition-"));
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  const categorized = rows.some((row) => row.category !== undefined);
  await db.run("create table items (i integer, id bigint, title varchar, category varchar)");
  const items = await db.createAppender("items");
  rows.forEach((row, i) => {
    items.appendInteger(i);
    items.appendBigInt(BigInt(i + 1));
    items.appendVarchar(row.title);
    row.category === undefined ? items.appendNull() : items.appendVarchar(row.category);
    items.endRow();
  });
  items.closeSync();
  await db.run("create table entries (t integer, idx integer, i integer)");
  const entries = await db.createAppender("entries");
  names.forEach((name, t) => lists.get(name).forEach((i, idx) => {
    entries.appendInteger(t);
    entries.appendInteger(idx);
    entries.appendInteger(i);
    entries.endRow();
  }));
  entries.closeSync();
  await db.run("create table terms (t integer, term varchar)");
  const terms = await db.createAppender("terms");
  names.forEach((name, t) => { terms.appendInteger(t); terms.appendVarchar(name); terms.endRow(); });
  terms.closeSync();

  const columns = "id, title" + (categorized ? ", category" : "");
  const level = categorized ? 9 : 3;
  const path = join(dir, "part.parquet").replaceAll("'", "''");
  // The writer's own options for posting files, so that sizes match the library's.
  const options = `compression zstd, compression_level ${level}, parquet_version v2, row_group_size_bytes '16MB'`;
  async function write(query) {
    const stats = await db.runAndReadAll(`copy (${query}) to '${path}' (format parquet, ${options}, return_stats)`);
    return Number(stats.getRowObjects()[0].file_size_bytes);
  }
  const cache = new Map();
  const cached = (key, make) => cache.get(key) ?? cache.set(key, make()).get(key);
  return {
    texts, lists, categorized,
    postings: [...lists.values()].reduce((a, list) => a + list.length, 0),
    /** Bytes of the file of every block of one term, by the start of the block. */
    sizes: (term, cuts) => cached(term + "\n" + cuts.join(), async () => {
      await db.run("create or replace temp table cuts as select unnest($1::integer[]) as a", ["[" + cuts.join() + "]"]);
      const folder = join(dir, "parts");
      const stats = await db.runAndReadAll(`copy (
        select '0:' || term as g, (idx - a)::integer as sdb_rank, ${columns}, a
        from (select * from entries where t = ${number.get(term)}) asof join cuts on idx >= a
        join terms using (t) join items using (i) order by a, idx
      ) to '${folder.replaceAll("'", "''")}' (format parquet, ${options}, partition_by (a), overwrite_or_ignore, return_stats)`);
      const sizes = new Map();
      for (const { filename, file_size_bytes } of stats.getRowObjects()) {
        const start = Number(/a=(\d+)/.exec(filename)[1]);
        assert.ok(!sizes.has(start), "a block was split into two files");
        sizes.set(start, Number(file_size_bytes));
      }
      assert.equal(sizes.size, cuts.length);
      await rm(folder, { recursive: true, force: true });
      return sizes;
    }),
    /** Bytes of the shared file that holds a short term, with every other term for which shared(term, n). */
    async bucketSize(term, buckets, rule, shared) {
      const at = hash("0:" + term, buckets);
      return cached(`bucket\n${rule}\n${buckets}\n${at}`, () => {
        const members = names.filter((name) =>
          hash("0:" + name, buckets) === at && shared(name, lists.get(name).length));
        return write(`select '0:' || term as g, idx as sdb_rank, ${columns}
          from (select * from entries where t in (${members.map((name) => number.get(name)).join(",")}))
          join terms using (t) join items using (i) order by g, idx`);
      });
    },
    /** File header and row size, from two sizes of a sample taken across the table. */
    async calibrate() {
      const sample = (n) => write(`select '0:ab' as g, (row_number() over (order by i) - 1)::integer as sdb_rank,
        ${columns} from (select * from items order by hash(i), i limit ${n}) order by sdb_rank`);
      const [small, large] = [await sample(32), await sample(256)];
      const row = (large - small) / 224;
      return { header: small - 32 * row, row };
    },
    async close() {
      db.closeSync();
      instance.closeSync();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
