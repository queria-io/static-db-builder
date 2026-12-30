import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { plan } from "./minimax.mjs";

const cuts = new Map();
export const fit = {};
export function prefix(n, stop, batch) {
  const ends = cuts.get(n);
  return ends ? ends.findIndex(b => b >= stop) + 1 : Math.ceil(stop / batch);
}

// One isolated build per process. Retain the stock file count for each
// list so neither the planner nor the reader needs to know the cuts.
export async function prepare(db, dictionary, batch, small, large) {
  fit.slope = (large - small) / 224;
  fit.intercept = small - 32 * fit.slope;
  fit.fallback = !(fit.slope > 0 && fit.intercept >= 0);
  const values = ["(0,0,0,0)"];
  if (!fit.fallback) {
    const frequencies = await db.runAndReadAll(
      `select distinct df from ${dictionary} where df > ${batch}`);
    for (const [df] of frequencies.getRows()) {
      const n = Number(df);
      const ends = plan(n, batch, fit.intercept / fit.slope, [], fit.windows);
      cuts.set(n, ends);
      ends.forEach((end, i) => values.push(`(${n},${ends[i-1] ?? 0},${end},${i})`));
    }
  }
  fit.frequencies = cuts.size;
  await db.run("create temp table sdb_cuts as select * from (values " +
    values.join(",") + ") as t(freq,lo,hi,part)");
}

// Reuse the exact sample SQL from #130, changing only count and path.
export function install(setting) {
  const dedicated = setting === "dedicated" || setting === "combined";
  let placed = false;
  fit.windows = setting === "windows" || setting === "combined";
  let loaded = false;
  registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      if (dedicated && url.endsWith("/dist/plugins/engine/parquet/planner/write.js")) {
        const before = "where df > ${rows}";
        const source = String(result.source);
        assert.equal(source.split(before).length, 3);
        placed = true;
        return { ...result, source: source.replaceAll(before, "where df > 32") };
      }
      if (setting === "dedicated" || !url.endsWith("/dist/plugins/engine/parquet/inverted-build.js"))
        return result;
      let source = String(result.source);
      const sample = source.slice(source.indexOf("const sample = await"), source.indexOf("const stats = sample"));
      assert.ok(sample.includes("limit 256"));
      const small = sample.replace("const sample", "const small")
        .replace("limit 256", "limit 32").replace("${path}", "${path}.small");
      const edits = [
        ["sizing.sizes[names.postings] = batch;", `sizing.sizes[names.postings] = batch;
          ${small}
          await (await import("${import.meta.url}")).prepare(db, dictionary, batch,
            Number(small.getRowObjects()[0].file_size_bytes), Number(stats.file_size_bytes));`],
        ["(idx // ${batch})", "coalesce(part, idx // ${batch})"],
        ["(idx % ${batch})", "coalesce(idx - lo, idx % ${batch})"],
        ["- 1 AS idx", "- 1 AS idx, count(*) OVER (PARTITION BY term) AS frequency"],
        ["payload, seq FROM ${staged})\n      )",
          "payload, seq FROM ${staged})\n      ) p left join sdb_cuts on frequency=freq and idx>=lo and idx<hi"],
      ];
      for (const [before, after] of edits) {
        assert.equal(source.split(before).length, 2, before);
        source = source.replace(before, () => after);
      }
      loaded = true;
      return { ...result, source };
    },
  });
  return () => {
    if (dedicated) assert.ok(placed);
    if (setting !== "dedicated") assert.ok(loaded && fit.fallback !== undefined);
  };
}
