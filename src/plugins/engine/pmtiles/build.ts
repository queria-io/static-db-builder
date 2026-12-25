import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { gunzipSync } from "node:zlib";
import type { SeparateOutput } from "../../../core/engine.js";
import { fileOf, firstRead, type Archive, type Metadata } from "./client.js";

export type Columns = { name: string; file: string; sha256?: string; from?: string; metadata?: Metadata };

const headerBytes = 127;
const isUrl = (path: string) => /^https?:\/\//.test(path);

/** from is a folder or the URL of one. */
export function locate(file: string, from?: string) {
  if (from === undefined || isUrl(file)) return file;
  return isUrl(from) ? new URL(file, from.replace(/\/?$/, "/")).href : join(from, file);
}

async function read(path: string): Promise<Readable> {
  if (!isUrl(path)) return createReadStream(path);
  const response = await fetch(path);
  if (!response.ok || !response.body) throw Error(response.status + " " + path);
  return Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
}

/** Checks the archive and returns its header and root directory. */
async function headOf(path: string, label: string, metadata: Metadata = {}) {
  const file = await open(path);
  try {
    const read = async (offset: number, length: number) => {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, offset);
      return buffer.subarray(0, bytesRead);
    };
    const header = await read(0, headerBytes);
    if (header.length < headerBytes || header.toString("latin1", 0, 7) !== "PMTiles" || header[7] !== 3)
      throw Error(`${label} is not a PMTiles archive of version 3`);
    const number = (at: number) => Number(header.readBigUInt64LE(at));
    const expected = Object.entries(metadata);
    if (expected.length) {
      const stored = await read(number(24), number(32));
      if (header[97] !== 1 && header[97] !== 2)
        throw Error(`Cannot read the metadata of ${label}. Compress it with gzip or not at all`);
      const found = JSON.parse((header[97] === 2 ? gunzipSync(stored) : stored).toString());
      for (const [key, value] of expected)
        if (found[key] !== value)
          throw Error(
            `${label} has ${key} ${JSON.stringify(found[key])} in its metadata, expected ${JSON.stringify(value)}`,
          );
    }
    const end = number(8) + number(16);
    if (end > firstRead) throw Error(`The root directory of ${label} is not in the first 16 KiB`);
    return (await read(0, end)).toString("base64");
  } finally {
    await file.close();
  }
}

/** Copies the archives as they are. Files are named by their content, so equal ones are kept once. */
export async function writeArchives({ db, rows, out }: SeparateOutput, columns: Columns) {
  const quote = (name: string) => `"${name}"`;
  const picked = [columns.name, columns.file, columns.sha256 ?? columns.file].map(quote);
  const found = await db.runAndReadAll(`select ${picked.join(", ")} from ${rows} order by 1`);
  const archives: Record<string, Archive> = Object.create(null);
  for (const [name, file, expected] of found.getRows() as (string | null)[][]) {
    if (!name || !file) throw Error(`${columns.name} and ${columns.file} cannot be empty`);
    if (Object.hasOwn(archives, name)) throw Error(`Several archives have the name ${name}`);
    const path = locate(file, columns.from);
    const hash = createHash("sha256");
    const temp = join(out, "copying");
    await pipeline(
      await read(path),
      async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(temp),
    );
    const sha256 = hash.digest("hex");
    if (columns.sha256 && expected !== sha256)
      throw Error(`${path} has the SHA-256 ${sha256}, but ${columns.sha256} is ${expected}`);
    const { size: bytes } = await stat(temp);
    const head = await headOf(temp, path, columns.metadata);
    await rename(temp, join(out, fileOf({ sha256 })));
    archives[name] = { sha256, bytes, head };
  }
  return archives;
}
