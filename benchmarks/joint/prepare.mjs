// Generate a separate #138 build wrapper with a third setting. The pinned
// source and library build are untouched. Fail if any patch point moves.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
const path = name => new URL("../../.sdb/v138/benchmarks/partitioning/" + name + ".mjs", import.meta.url);
const model = JSON.stringify(new URL("./model.mjs", import.meta.url).href);
let source = await readFile(path("sizing"), "utf8");
function patch(before, after) {
  assert.equal(source.split(before).length, 2, before);
  source = source.replace(before, () => after);
}
patch("return planShared(lists, await calibrate((rows) => sample(from, rows)), batch, slots, start, ownScale);", `
    const fit = await calibrate(n => sample(from, n));
    const fallback = { files: planned, own: batch };
    if (!(fit.header > 0 && fit.row > 0 && Number.isFinite(fit.header / fit.row))) return fallback;
    const allocation = planShared(lists, fit, batch, slots, start, ownScale);
    if (allocation.excess > 1 || allocation.files + allocation.dedicated > slots) return fallback;
    return allocation;`);
patch("for (; ; excess *= 2)", "for (; excess <= 1; excess *= 2)");
patch("    if (files + dedicated <= slots || files === 1)", "    if (files + dedicated > slots) return { excess: 2 };\n    if (files + dedicated <= slots)");
patch('  const files = filesFor(Number(rows), await calibrate((n) => sample("sdb_input", n)), name.endsWith(".terms") ? terms : start);', `
  const fit = await calibrate(n => sample("sdb_input", n));
  if (!(fit.header > 0 && fit.row > 0 && Number.isFinite(fit.header / fit.row))) return { files: planned };
  if (name.endsWith(".terms")) {
    const { chooseDictionary } = await import(${model});
    const ceiling = setting.bounded ? filesFor(Number(rows), fit, 1) : slots;
    return { files: chooseDictionary({ ...fit, rows: Number(rows), slots: Math.min(ceiling, slots) }) };
  }
  const files = filesFor(Number(rows), fit, start);`);
patch('batch = (await import("', 'if (row > 0 && small > 64 * row) batch = (await import("');
patch("const size = async (rows)", "batch = 2 ** Math.floor(Math.log2(Math.min(4096, target)));\n        const size = async (rows)");
await writeFile(path("joint"), source, { flag: "wx" });
source = await readFile(path("library"), "utf8");
patch('"sizing.mjs"', 'excess.joint ? "joint.mjs" : "sizing.mjs"');
await writeFile(path("runner"), source, { flag: "wx" });
