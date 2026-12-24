import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { Storage } from "../../../core/host.js";

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;
/** null when there is no file. */
const orNull = <T>(reading: Promise<T>) =>
  reading.catch((error) => {
    if (code(error) === "ENOENT") return null;
    throw error;
  });
const etagOf = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/** Files in a folder. Names that start with a dot are unfinished writes and locks. */
export function openDirectory(directory: string): Storage {
  const root = resolve(directory);

  async function replace(target: string, data: Uint8Array) {
    // Readers see the old file or the new one, never a part of it.
    const temporary = join(dirname(target), `.${basename(target)}.${randomUUID()}`);
    try {
      await writeFile(temporary, data);
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  return {
    async read(path, range) {
      const target = join(root, path);
      if (!range) {
        const data = await orNull(readFile(target));
        return data && { data: new Uint8Array(data).buffer, etag: etagOf(data) };
      }
      const file = await orNull(open(target));
      if (!file) return null;
      try {
        const data = new Uint8Array(range.length);
        const { bytesRead } = await file.read(data, 0, range.length, range.offset);
        if (bytesRead !== range.length) throw Error("short range of " + path);
        return { data: data.buffer, etag: "" };
      } finally {
        await file.close();
      }
    },
    async write(path, data, { expected }) {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      if (expected === undefined) {
        await replace(target, data);
        return true;
      }
      // Compare and replace as one step, also against another process.
      const lock = join(dirname(target), `.${basename(target)}.lock`);
      const held = await open(lock, "wx").catch((error) => {
        if (code(error) !== "EEXIST") throw error;
        throw Error(`Another deploy is writing ${target}. If none is running, delete ${lock}`);
      });
      try {
        const found = await orNull(readFile(target));
        if ((found && etagOf(found)) !== expected) return false;
        await replace(target, data);
        return true;
      } finally {
        await held.close();
        await rm(lock, { force: true });
      }
    },
    async remove(path) {
      const target = join(root, path);
      await rm(target, { force: true });
      // Folders that still have files stay.
      for (let folder = dirname(target); folder !== root; folder = dirname(folder))
        if (!(await rmdir(folder).then(() => true, () => false))) break;
    },
    async list(prefix) {
      const names = await orNull(readdir(join(root, prefix), { recursive: true, withFileTypes: true }));
      const files = (names ?? []).filter((entry) => entry.isFile() && !entry.name.startsWith("."));
      const found: { path: string; bytes: number }[] = [];
      // One batch at a time, to stay within the limit of open files.
      for (let i = 0; i < files.length; i += 256)
        found.push(
          ...(await Promise.all(
            files.slice(i, i + 256).map(async ({ parentPath, name }) => {
              const file = join(parentPath, name);
              return {
                path: relative(root, file).split(sep).join("/"),
                bytes: (await stat(file)).size,
              };
            }),
          )),
        );
      return found;
    },
  };
}
