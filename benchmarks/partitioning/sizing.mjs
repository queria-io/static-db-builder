// The break-even rule for files that several keys share, tried on the real writer.
//
// Loaded with --import into the process of a build. SIZING is the excess a read may have, in file
// headers. Without it the writer stays as it is. Never publish an index that this built.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const start = Number(process.env.SIZING);

/** Bytes of a file without rows, and of each row, from two samples of whole keys. */
async function calibrate(size) {
  const [small, large] = [await size(64), await size(256)];
  const row = (large - small) / 192;
  return { header: small - 64 * row, row };
}

/** Files of a hash table: each holds about as many bytes of rows as `excess` headers. */
export const filesFor = (rows, { header, row }, excess) =>
  2 ** Math.max(0, Math.round(Math.log2((rows * row) / (header * excess))));

/**
 * Doubles the excess until the files fit. `lists` are the row counts of the keys that may get files
 * of their own, in blocks of `batch` rows. Returns the number of shared files and the longest list
 * that stays in them.
 */
export function planShared(lists, fitted, batch, slots, excess = 1) {
  const { header, row } = fitted;
  for (; ; excess *= 2) {
    const own = Math.min(batch, Math.max(1, Math.round((excess * header) / row)));
    let shared = 0, dedicated = 0;
    for (const n of lists) n > own ? (dedicated += Math.ceil(n / batch)) : (shared += n);
    const files = shared ? filesFor(shared, fitted, excess) : 1;
    if (files + dedicated <= slots || files === 1) return { files, own, excess, dedicated };
  }
}

/** Called by the patched writer, once for each hash table of an index. */
export async function plan({ db, name, table, slots, planned, relation, batch, sample }) {
  const read = async (sql) => (await db.runAndReadAll(sql)).getRows();
  if (table.postings) {
    const dictionary = relation(table.postings.dictionary);
    const from = `(select i.* from sdb_input i join ${dictionary} d on i.g = '0:' || d.g where d.df <= ${batch})`;
    const lists = (await read(`select df from ${dictionary}`)).map(([df]) => Number(df));
    if (lists.reduce((a, b) => a + (b <= batch ? b : 0), 0) <= 256) return { files: planned, own: batch };
    return planShared(lists, await calibrate((rows) => sample(from, rows)), batch, slots, start);
  }
  if (!/[.](terms|filters)$/.test(name)) return { files: planned };
  // Diagnostic ablation for #134. Leave the dictionary at the stock size.
  if (name.endsWith(".terms") && process.env.SDB_STOCK_TERMS === "1") return { files: planned };
  const [[rows]] = await read("select count(*) from sdb_input");
  if (rows <= 256) return { files: 1 };
  const files = filesFor(Number(rows), await calibrate((n) => sample("sdb_input", n)), start);
  return { files: Math.min(files, 2 ** Math.floor(Math.log2(slots))) };
}

if (start) registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith("/dist/plugins/engine/parquet/planner/write.js")) return result;
    let source = String(result.source);
    const replace = (before, count, after) => {
      assert.equal(source.split(before).length, count + 1, before);
      source = source.replaceAll(before, () => after);
    };
    replace("const buckets = override ?? defaultBuckets;", 1, `
      const sizing = await (await import("${import.meta.url}")).plan({ db, name, table: t, slots, relation,
        planned: defaultBuckets,
        batch: t.postings && (t.postings.rows === "auto" ? postingRows[name] : t.postings.rows),
        sample: async (from, rows) => Number((await db.runAndReadAll("copy (select * from " + from +
          " order by hash(g), g limit " + rows + ") to '" + quote(temp + "/sizing.parquet") +
          "' (format parquet, compression " + codec(name) + ", return_stats)")).getRowObjects()[0].file_size_bytes),
      });
      const buckets = override ?? sizing.files;`);
    // A list that would fill a shared file alone gets files of its own.
    replace("where df > ${rows}", 2, "where df > ${sizing.own}");
    return { ...result, source };
  },
});
