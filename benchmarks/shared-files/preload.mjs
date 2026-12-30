// Load only in the isolated #133 build child. Preserve the normal long
// list allocation, then let additional single-chunk keys use spare slots.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { writeFileSync } from "node:fs";
import { allocate } from "./allocate.mjs";

export async function promote(db, dictionary, rows, buckets, slots, overrides, partial) {
  assert.ok(!partial, "Whole-file routing required");
  const mode = process.env.SDB_RESEARCH_MODE;
  const terms = await db.runAndReadAll(
    `select g, df, sdb_hash('0:' || g, ${buckets}) from ${dictionary} order by df desc, g`);
  const items = [];
  for (const [term, count, bucket] of terms.getRows()) {
    const df = Number(count);
    if (df > rows) {
      assert.ok(overrides.has("0:" + term), "Long list exceeded reserved slots");
    } else items.push({ term, df, bucket });
  }
  const spare = slots - buckets - overrides.size;
  const selected = mode === "auto" ? [] :
    ["32", "82"].includes(mode) ? items.filter(item => item.df > Number(mode)).slice(0, spare).map(item => item.term) :
    allocate(items, Math.min(spare, 512), mode);
  for (const term of selected) overrides.set("0:" + term, buckets + overrides.size);
  writeFileSync(process.env.SDB_RESEARCH_STATS, JSON.stringify({
    rows, buckets, spare, promotions: selected.length, shortKeys: items.length,
  }), { flag: "wx" });
}

registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith("/dist/plugins/engine/parquet/planner/write.js")) return result;
    let source = String(result.source);
    const marker = "// With one hash bucket";
    const update = "where df > ${rows}`);";
    assert.equal(source.split(marker).length, 2);
    assert.equal(source.split(update).length, 2);
    source = source.replace(marker, () => `await (await import(${JSON.stringify(import.meta.url)})).promote(
      db, relation(dictionary), rows, buckets, slots, overrides, partial);
      ${marker}`);
    // Non-promoted keys map to bucket zero in this lookup and keep null.
    if (process.env.SDB_RESEARCH_MODE !== "auto") source = source.replace(update, "`);");
    return { ...result, source };
  },
});
