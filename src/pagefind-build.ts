import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { project, type Description, type Document, type Output } from "./articles.js";

function checked<T extends { errors: string[] }>(result: T) {
  if (result.errors.length) throw Error(result.errors.join("\n"));
  return result;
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

export async function writePagefind(ctx: Output, spec: Description, projection?: "grouped") {
  const data = await documents(ctx, spec);
  if (!data.length) throw Error("Pagefind needs at least one document");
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
      const content = spec.fields.map((k) => row[k]).join("\n\n");
      if (!content.trim()) throw Error("Empty Pagefind document " + id);
      checked(
        await index.addCustomRecord({ url: "/" + id, language: spec.language, content, filters }),
      );
    }
    checked(await index.writeFiles({ outputPath: ctx.out }));
    const limit = Math.min(ctx.limits.maxReadBytes, ctx.limits.maxFile);
    const rows = data.map((row) => JSON.stringify(project(row, spec.select)));
    const sizes = rows.map((row) => Buffer.byteLength(row));
    const bytes = sizes.reduce((total, size) => total + size + 1, 1);
    if (bytes <= limit && (projection !== "grouped" || rows.length === 1)) {
      await writeFile(join(ctx.out, "rows.json"), "[" + rows.join(",") + "]");
      return { mode: "single", bytes, limit, files: 1 };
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
    return { mode: "grouped", bytes, limit, files: starts.length, starts };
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
