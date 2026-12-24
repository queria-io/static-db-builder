import { createHash } from "node:crypto";
import { existsSync, createReadStream } from "node:fs";
import { copyFile, link, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { identifier } from "../../../core/names.js";
import { describe } from "../../../core/source-schema.js";
import { parquetFiles, type SourcePlugin, type SourceTable } from "../../../core/source.js";

type Paths = string | readonly string[];
export type LocalInput = Paths | Record<string, Paths>;
export type Options = { snapshotDir?: string };
export type CsvOptions = Options & { types?: Readonly<Record<string, string>> };
const quote = (s: string) => "'" + s.replaceAll("'", "''") + "'";
async function digest(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

// Publish a complete file without replacing an existing snapshot, even when two builds race.
async function freeze(temp: string, root: string, suffix: string) {
  const hash = await digest(temp);
  const path = join(root, hash + suffix);
  try {
    await link(temp, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if ((await digest(path)) !== hash) throw Error("Damaged source snapshot " + path);
  }
  await rm(temp);
  return { path, hash, bytes: (await stat(path)).size };
}

export type Format = "csv" | "parquet";

/**
 * Copies local files before the build reads them, and names the copy by its content.
 * input can be a function when the files are found at build time.
 */
export function local(
  input: LocalInput | (() => LocalInput),
  format: Format | ((path: string) => Format),
  options: CsvOptions,
): SourcePlugin {
  const types = Object.entries(options.types ?? {}).map(
    ([name, type]) => quote(name) + ": " + quote(type),
  );
  const overrides = types.length ? ", types={" + types.join(", ") + "}" : "";
  return {
    async snapshot({ db, table, outDir }) {
      const found = typeof input === "function" ? input() : input;
      const unnamed = typeof found === "string" || Array.isArray(found);
      const entries: [string, Paths][] = unnamed
        ? [[table ?? "input", found as Paths]]
        : Object.entries(found);
      const primary = table ?? (entries.length === 1 ? entries[0][0] : undefined);
      if (!primary) throw Error("Select a source table with table");
      if (!entries.some(([name]) => name === primary))
        throw Error(
          `The source has no table ${primary}. Its tables: ${entries.map(([name]) => name).join(", ")}`,
        );
      const root = resolve(options.snapshotDir ?? ".sdb/sources");
      if (/[?*\[\]]/.test(root)) throw Error("expected explicit snapshot directory");
      if (outDir && (root === resolve(outDir) || root.startsWith(resolve(outDir) + sep)))
        throw Error("Keep snapshotDir outside the folder of the index, so that source rows are not published");
      await mkdir(root, { recursive: true });
      const stage = await mkdtemp(join(root, ".copy-"));
      const tables: Record<string, SourceTable> = Object.create(null);
      try {
        for (const [name, paths] of entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
          identifier(name);
          const files = [];
          let text = false;
          for (const path of typeof paths === "string" ? [paths] : paths) {
            if (!path || /[?*\[\]]/.test(path)) throw Error("expected explicit local paths");
            if (!existsSync(path))
              throw Error(`Source file not found: ${path}. Looked for ${resolve(path)}`);
            const temp = join(stage, "part.parquet");
            if ((typeof format === "function" ? format(path) : format) === "csv") {
              text = true;
              // Freeze the input before sniffing and conversion. Never infer numeric identifiers.
              const raw = join(stage, "input.csv");
              await copyFile(path, raw);
              await db.run(
                `COPY (SELECT * FROM read_csv(${quote(raw)}, header=true, delim=',', all_varchar=true, hive_partitioning=false, strict_mode=true${overrides})) TO ${quote(temp)} (FORMAT PARQUET)`,
              );
            } else await copyFile(path, temp);
            files.push(await freeze(temp, root, ".parquet"));
          }
          const list = await parquetFiles(
            db,
            files.map((f) => f.path),
          );
          const relation = `read_parquet(${list}, hive_partitioning=false)`;
          const schema = await describe(db, relation);
          const untyped = schema
            .map((c) => c.name)
            .filter((c) => !Object.hasOwn(options.types ?? {}, c));
          tables[name] = {
            relation,
            schema,
            ...(text && { untyped }),
            reusableFiles: files,
            bytes: files.reduce((sum, f) => sum + f.bytes, 0),
          };
        }
        const inventory = Object.entries(tables).map(([name, t]) => [
          name,
          t.reusableFiles!.map((f) => f.hash),
        ]);
        const inventoryPath = join(stage, "files.json");
        await writeFile(inventoryPath, JSON.stringify(inventory));
        const { hash: version } = await freeze(inventoryPath, root, ".json");
        return { primary, version, tables, unnamed };
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
    },
  };
}
