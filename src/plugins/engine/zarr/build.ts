import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import type { SeparateOutput } from "../../../core/engine.js";
import { quote } from "../../../core/json-row.js";
import type { Grid, Layout } from "./client.js";

async function writeGrid(
  { db, rows, limits }: SeparateOutput,
  { value, axes, chunks }: Grid,
  out: string,
  used: number,
) {
  const names = axes.map(quote);
  const [[count, missing, negative, cells, ...largest]] = (
    await db.runAndReadAll(
      `select count(*),
         count(*) filter (${[value, ...axes].map((name) => `${quote(name)} is null`).join(" or ")}),
         count(*) filter (${names.map((name) => `${name} < 0`).join(" or ")}),
         count(distinct (${names.join(", ")})),
         ${names.map((name) => `max(${name})`).join(", ")}
       from ${rows}`,
    )
  ).getRows();
  if (Number(missing)) throw Error(`NULL in ${[value, ...axes].join(", ")}. Filter those rows out.`);
  if (Number(negative)) throw Error(`${axes.join(", ")} must be 0 or more`);
  if (Number(cells) !== Number(count))
    throw Error(`${axes.join(", ")}: ${Number(count) - Number(cells)} rows share a position with another row`);
  const shape = largest.map((max) => (max === null ? 0 : Number(max) + 1));
  const size = chunks.reduce((a, b) => a * b, 1);
  const keys = names.map((name, i) => `${name} // ${chunks[i]}`);
  const [[files]] = (
    await db.runAndReadAll(`select count(distinct (${keys.join(", ")})) from ${rows}`)
  ).getRows();
  // The metadata file counts too.
  if (used + Number(files) + 1 > limits.maxFiles)
    throw Error(
      `${value}: ${files} chunks do not fit in the ${limits.maxFiles} files of the host. Use larger chunks`,
    );
  const inside = names.map((name, i) => `${name} % ${chunks[i]}`);
  const result = await db.stream(
    `select ${keys.join(", ")}, ${inside.join(", ")}, ${quote(value)}::float
     from ${rows} order by ${keys.map((_, i) => i + 1).join(", ")}`,
  );
  let key: string | undefined;
  let data = new Float32Array(size).fill(NaN);
  async function flush() {
    if (key === undefined) return;
    const file = join(out, "c", key);
    await mkdir(dirname(file), { recursive: true });
    const bytes = zstdCompressSync(new Uint8Array(data.buffer));
    if (bytes.length > limits.maxFile)
      throw Error(`${value}: a chunk is larger than one file of the host. Use smaller chunks`);
    await writeFile(file, bytes);
    data = new Float32Array(size).fill(NaN);
  }
  for (;;) {
    const chunk = await result.fetchChunk();
    if (!chunk?.rowCount) break;
    for (const row of chunk.getRows()) {
      const next = row.slice(0, axes.length).join("/");
      if (next !== key) {
        await flush();
        key = next;
      }
      let at = 0;
      for (let i = 0; i < axes.length; i++) at = at * chunks[i] + Number(row[axes.length + i]);
      data[at] = Number(row[axes.length * 2]);
    }
  }
  await flush();
  await writeFile(
    join(out, "zarr.json"),
    JSON.stringify({
      zarr_format: 3,
      node_type: "array",
      shape,
      data_type: "float32",
      chunk_grid: { name: "regular", configuration: { chunk_shape: chunks } },
      chunk_key_encoding: { name: "default", configuration: { separator: "/" } },
      fill_value: "NaN",
      codecs: [
        { name: "bytes", configuration: { endian: "little" } },
        { name: "zstd", configuration: { level: 3, checksum: false } },
      ],
      dimension_names: axes,
      attributes: {},
    }),
  );
  return { shape, files: Number(files) + 1 };
}

/** Writes a Zarr v3 array for each search. Chunks without rows have no file. */
export async function writeArray(
  context: SeparateOutput,
  searches: Record<string, Grid>,
): Promise<Layout> {
  const layout: Layout = {};
  let used = 0;
  for (const [id, grid] of Object.entries(searches)) {
    const out = join(context.out, id);
    await mkdir(out);
    const { shape, files } = await writeGrid(context, grid, out, used);
    used += files;
    layout[id] = { shape };
  }
  return layout;
}
