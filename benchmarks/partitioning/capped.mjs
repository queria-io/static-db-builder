// The real client with a limit on the dictionary files of one search. globalThis.sdbCap sets it.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

/** Keeps the files that hold the most keys. Any subset of the keys gives a correct search. */
export function keepFiles(parts, cap) {
  const kept = [...parts].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]).slice(0, cap);
  const dropped = [...parts.values()].flat().length - kept.flatMap(([, keys]) => keys).length;
  return { kept: new Map(kept), dropped };
}

registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    const patch = (before, after) => {
      const source = String(result.source);
      assert.equal(source.split(before).length, 2, before);
      result.source = source.replace(before, () => after);
    };
    if (url.endsWith("/dist/plugins/engine/parquet/planner/reader.js"))
      patch("const ranges = layout.ranges?.[name];", `
        if (name.endsWith(".terms")) {
          globalThis.sdbAsked = wanted.size;
          if (globalThis.sdbCap && parts.size > globalThis.sdbCap) {
            const { kept, dropped } = (await import("${import.meta.url}")).keepFiles(parts, globalThis.sdbCap);
            parts.clear();
            for (const [part, group] of kept) parts.set(part, group);
            globalThis.sdbAsked -= dropped;
          }
        }
        const ranges = layout.ranges?.[name];`);
    if (url.endsWith("/dist/plugins/engine/parquet/contains.js"))
      patch("found.length < termsOf(wanted, size).length", "found.length < globalThis.sdbAsked");
    return result;
  },
});
