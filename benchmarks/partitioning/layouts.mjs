import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// The count for a prefix uses the frequency of the entire list.
export function chunks(setting, n, df) {
  if (setting === "variable") return 1 + Math.ceil(Math.max(0, n - 32) / 256);
  if (setting === "token") return Math.ceil(n / (df > 512 ? 128 : 32));
  return setting === "omitted" ? 1 : Math.ceil(n / setting);
}

// Research-only shim for the compiled #130 modules. No changes on disk.
// Both layouts split iff df > 32. The planner can keep that threshold.
// Never use the generated index outside this process or with filters.
export function experiment(setting) {
  if (!["token", "variable"].includes(setting)) return () => {};
  const count = df => '(' + chunks + ')("' + setting + '", ' + df + ', ' + df + ')';
  const divisor = "(CASE WHEN freq > 512 THEN 128 ELSE 32 END)";
  const edits = new Map([
    ["inverted-build.js", [
      ["- 1 AS idx", "- 1 AS idx, count(*) OVER (PARTITION BY term) AS freq"],
      ["idx // ${batch}", setting === "token" ? "idx // " + divisor :
        "CASE WHEN idx < 32 THEN 0 ELSE 1 + (idx - 32) // 256 END"],
      ["idx % ${batch}", setting === "token" ? "idx % " + divisor :
        "CASE WHEN idx < 32 THEN idx ELSE (idx - 32) % 256 END"],
    ]],
    ["planner/write.js", [["Math.ceil(Number(df) / rows)", count("Number(df)")]]],
    ["contains.js", [["Math.ceil(rarest.df / batchRows)", count("rarest.df")]]],
  ]);
  registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      const name = url.split("/dist/plugins/engine/parquet/")[1];
      if (!edits.has(name)) return result;
      let source = String(result.source);
      for (const [before, after] of edits.get(name)) {
        assert.equal(source.split(before).length, 2, before);
        source = source.replace(before, () => after);
      }
      edits.delete(name);
      return { ...result, source };
    },
  });
  return () => assert.equal(edits.size, 0);
}
