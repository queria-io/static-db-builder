// Load with --import before the client. Each lookup owns its pending keys.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { AsyncLocalStorage } from "node:async_hooks";

const storage = new AsyncLocalStorage();
export function run(policy, task) {
  return storage.run(policy, task);
}
export function split(parts, pending) {
  if (!pending || !storage.getStore()?.cap || parts.size <= 6) return;
  const order = [...parts].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]);
  for (const [id, keys] of order.slice(6)) {
    pending.push(keys);
    parts.delete(id);
  }
}
export function refine(df, batch, files) {
  if (!batch || !files) return false;
  const chunks = Math.ceil(df / batch);
  return Math.ceil(files / 6) <= Math.ceil(Math.log2(chunks + 1)) - 1;
}
export async function lookup(load, keys, batch) {
  const pending = [];
  const entries = await load(keys, pending);
  const deferred = pending.flat();
  if (entries.length < keys.length - deferred.length || !entries.length) return [];
  const policy = storage.getStore();
  if (pending.length) {
    policy.partial++;
    const min = entries.reduce((d, entry) => Math.min(d, Number(entry.df)), Infinity);
    const reopen = policy.decide
      ? policy.decide(min, batch, pending.length)
      : policy.adaptive && refine(min, batch, pending.length);
    if (reopen) {
      policy.extra++;
      entries.push(...await load(deferred));
      if (entries.length < keys.length) return [];
    }
  }
  return entries;
}
registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    function replace(before, after) {
      const source = String(result.source);
      assert.equal(source.split(before).length, 2, before);
      result.source = source.replace(before, () => after);
    }
    const helper = JSON.stringify(import.meta.url);
    if (url.endsWith("/dist/plugins/engine/parquet/planner/reader.js")) {
      replace("async function getMany(read, name, keys, filters)", "async function getMany(read, name, keys, filters, pending)");
      replace("const ranges = layout.ranges?.[name];",
        `if (pending) (await import(${helper})).split(parts, pending);
        const ranges = layout.ranges?.[name];`);
    }
    if (url.endsWith("/dist/plugins/engine/parquet/inverted.js")) {
      replace("const entries = await db.getMany(read, dictionary, tokens);\n                    return entries.map(({ g, df, first_file })",
        `const entries = await (await import(${helper})).lookup(
          (keys, pending) => db.getMany(read, dictionary, keys, undefined, pending),
          tokens, db.postingRows(postings));
          return entries.map(({ g, df, first_file })`);
    }
    if (url.endsWith("/dist/plugins/engine/parquet/contains.js"))
      replace("found.length < termsOf(wanted, size).length", "found.length === 0");
    return result;
  },
});
