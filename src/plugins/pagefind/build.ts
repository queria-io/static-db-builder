import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SeparateFiles } from "../../core/engine.js";
import type { Language } from "../../core/language.js";
import { normalizer } from "../../core/normalize.js";
import { project, type Description, type Document, type Output } from "./articles.js";

const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

function checked<T extends { errors: string[] }>(result: T) {
  if (result.errors.length) throw Error(result.errors.join("\n"));
  return result;
}

/**
 * Pagefind takes the search language from <html lang>, not from an option. This makes the
 * script read the language of the index instead, so every page and Node.js split words alike.
 */
async function setLanguage(path: string, language: string) {
  const page = `const document = { currentScript: null, querySelector: () => ({ getAttribute: () => ${JSON.stringify(language)} }) };\n`;
  const code = Buffer.from(page + (await readFile(path, "utf8")));
  await writeFile(path, code);
  return digest(code);
}

async function documents({ db, rows }: Output, { fields, filterBy, select }: Description) {
  const columns = [...new Set([...fields, ...filterBy, ...select])];
  const sql = columns.map((key) => '"' + key + '"').join(", ");
  const result = await db.runAndReadAll("select " + sql + " from " + rows);
  const data = result.getRowObjects() as Document[];
  for (const row of data) {
    for (const name of columns)
      if (typeof row[name] !== "string") throw Error("Invalid text column " + name);
  }
  return data;
}

export async function writePagefind(
  ctx: Output,
  spec: Description,
  projection?: "grouped",
  prepare?: Language["prepare"],
) {
  const data = await documents(ctx, spec);
  if (!data.length) throw Error("Pagefind needs at least one document");
  const normalize = normalizer(spec.normalize);
  const language = await prepare?.();
  const analysis = language && { analysis: language.record };
  const { createIndex } = await import("pagefind");
  const { index } = checked(await createIndex());
  if (!index) throw Error("Cannot create Pagefind index");
  try {
    // Keep projected fields out of searchable metadata. URLs identify rows within this build only.
    for (const [id, row] of data.entries()) {
      const filters = Object.fromEntries(
        spec.filterBy.map((k) => {
          if (!row[k].trim()) throw Error("Pagefind requires nonempty filters: " + k);
          return [k, [row[k]]];
        }),
      );
      const text = normalize(spec.fields.map((k) => row[k]).join("\n\n"));
      if (!text.trim()) throw Error("Empty Pagefind document " + id);
      const spellings = language?.spellings(text) ?? [];
      const content = spellings.length ? text + "\n\n" + spellings.join("、") : text;
      checked(
        await index.addCustomRecord({ url: "/" + id, language: spec.language, content, filters }),
      );
    }
    checked(await index.writeFiles({ outputPath: ctx.out }));
    const script = await setLanguage(join(ctx.out, "pagefind.js"), spec.language);
    const limit = Math.min(ctx.limits.maxReadBytes, ctx.limits.maxFile);
    const rows = data.map((row) => JSON.stringify(project(row, spec.select)));
    const sizes = rows.map((row) => Buffer.byteLength(row));
    const bytes = sizes.reduce((total, size) => total + size + 1, 1);
    if (bytes <= limit && (projection !== "grouped" || rows.length === 1)) {
      await writeFile(join(ctx.out, "rows.json"), "[" + rows.join(",") + "]");
      return { mode: "single", bytes, limit, files: 1, script, ...analysis };
    }
    // Store only the first ordinal in each contiguous range. Pagefind URLs are unchanged.
    const starts: number[] = [];
    const split = bytes <= limit ? Math.ceil(rows.length / 2) : -1;
    let start = 0,
      used = 1;
    async function flush(end: number) {
      await writeFile(
        join(ctx.out, "rows-" + start + ".json"),
        "[" + rows.slice(start, end).join(",") + "]",
      );
      starts.push(start);
      start = end;
      used = 1;
    }
    for (const [i, size] of sizes.entries()) {
      if (size + 2 > ctx.limits.maxFile) throw Error("Pagefind projected row exceeds file limit");
      if (i > start && (used + size + 1 > limit || i === split)) await flush(i);
      used += size + 1;
    }
    await flush(rows.length);
    return { mode: "grouped", bytes, limit, files: starts.length, starts, script, ...analysis };
  } finally {
    await index.deleteIndex();
  }
}

/** Each search of a table keeps its own Pagefind directory. */
export async function writeSearches(
  ctx: Output,
  searches: Record<string, { write(ctx: Output): Promise<Record<string, unknown>> }>,
) {
  const layouts: Record<string, unknown> = {};
  for (const [id, search] of Object.entries(searches)) {
    const out = join(ctx.out, id);
    await mkdir(out);
    layouts[id] = await search.write({ ...ctx, out });
  }
  return layouts;
}

type Files = SeparateFiles["files"];
const opened = new Map<string, Files>();
const modules = new Map<string, Promise<{ createInstance(options: object): unknown }>>();
let count = 0;

/**
 * Runs the Pagefind script of an index in Node.js, so that a build can check searches.
 * The script reads with fetch. Here fetch goes to files, where the reads are counted.
 */
export async function openInNode(files: Files, script: unknown, options: object) {
  const source = await files("pagefind.js");
  if (!source) throw Error("Missing pagefind.js");
  const hash = digest(new Uint8Array(source));
  if (hash !== script) throw Error("pagefind.js differs from the manifest. Run sdb build again.");
  (globalThis as Record<symbol, unknown>)[Symbol.for("sdb.pagefind")] = read;
  let module = modules.get(hash);
  if (!module) {
    const code =
      'const fetch = globalThis[Symbol.for("sdb.pagefind")];\n' + new TextDecoder().decode(source);
    module = import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
    modules.set(hash, module);
  }
  const { createInstance } = await module;
  const id = String(count++);
  opened.set(id, files);
  return createInstance({ ...options, basePath: `sdb:/${id}/` });
}

async function read(url: string) {
  const [, id, path] = /^sdb:\/(\d+)\/([^?]+)/.exec(url) ?? [];
  const data = await opened.get(id)?.(path);
  return data ? new Response(data) : new Response(null, { status: 404 });
}
