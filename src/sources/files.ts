import type { DuckDBConnection } from "@duckdb/node-api";
import { createHash } from "node:crypto";
import { existsSync, createReadStream } from "node:fs";
import { copyFile, link, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { identifier } from "../core/names.js";
import { describe } from "../core/source-schema.js";
import type { Files, SourcePlugin, SourceTable } from "./source.js";

// Reject implicit casts between files. DuckDB carries the full logical types,
// including nested values, through the build without a JS type mapping.
async function parquetSource(db: DuckDBConnection, files: readonly string[]) {
  if (!Array.isArray(files) || !files.length) throw Error("missing Parquet files");
  let schema: string | undefined;
  const paths = [];
  for (const file of files) {
    if (typeof file !== "string" || !file || /[?*\[\]]/.test(file))
      throw Error("expected explicit Parquet paths");
    const path = "'" + file.replaceAll("'", "''") + "'";
    const fields = await db.runAndReadAll(
      `describe select * from read_parquet(${path}, hive_partitioning=false)`,
    );
    const signature = JSON.stringify(fields.getRows());
    if (schema !== undefined && schema !== signature)
      throw Error(
        "incompatible Parquet columns: " +
          file +
          ". Match column order and types to " +
          files[0] +
          " before building.",
      );
    schema = signature;
    paths.push(path);
  }
  return `[${paths.join(",")}]`;
}

export function legacyFiles(input: Files): SourcePlugin {
  return {
    async snapshot({ db }) {
      const list = await parquetSource(db, input.files);
      const relation = `read_parquet(${list}, hive_partitioning=false)`;
      const stats = await db.runAndReadAll(
        `select sum(file_size_bytes) from parquet_file_metadata(${list})`,
      );
      const bytes = Number(stats.value(0, 0));
      return {
        version: input.version,
        createdAt: input.createdAt,
        primary: "input",
        unnamed: true,
        tables: { input: { relation, schema: await describe(db, relation), bytes } },
      };
    },
  };
}

type Paths = string | readonly string[];
type LocalInput = Paths | Record<string, Paths>;
type Options = { snapshotDir?: string };
type CsvOptions = Options & { types?: Readonly<Record<string, string>> };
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

function local(input: LocalInput, format: "csv" | "parquet", options: CsvOptions): SourcePlugin {
  const types = Object.entries(options.types ?? {}).map(
    ([name, type]) => quote(name) + ": " + quote(type),
  );
  const overrides = types.length ? ", types={" + types.join(", ") + "}" : "";
  return {
    async snapshot({ db, table, outDir }) {
      const unnamed = typeof input === "string" || Array.isArray(input);
      const entries: [string, Paths][] = unnamed
        ? [[table ?? "input", input as Paths]]
        : Object.entries(input);
      const primary = table ?? (entries.length === 1 ? entries[0][0] : undefined);
      if (!primary || !entries.some(([name]) => name === primary))
        throw Error("Select a source table with table");
      const root = resolve(options.snapshotDir ?? ".sdb/sources");
      if (/[?*\[\]]/.test(root)) throw Error("expected explicit snapshot directory");
      if (outDir && (root === resolve(outDir) || root.startsWith(resolve(outDir) + sep)))
        throw Error("Keep snapshotDir outside outDir so source rows are not published");
      await mkdir(root, { recursive: true });
      const stage = await mkdtemp(join(root, ".copy-"));
      const tables: Record<string, SourceTable> = Object.create(null);
      try {
        for (const [name, paths] of entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
          identifier(name);
          const files = [];
          for (const path of typeof paths === "string" ? [paths] : paths) {
            if (!path || /[?*\[\]]/.test(path)) throw Error("expected explicit local paths");
            if (!existsSync(path))
              throw Error(`Source file not found: ${path}. Looked for ${resolve(path)}`);
            const temp = join(stage, "part.parquet");
            if (format === "csv") {
              // Freeze the input before sniffing and conversion. Never infer numeric identifiers.
              const raw = join(stage, "input.csv");
              await copyFile(path, raw);
              await db.run(
                `COPY (SELECT * FROM read_csv(${quote(raw)}, header=true, delim=',', all_varchar=true, hive_partitioning=false, strict_mode=true${overrides})) TO ${quote(temp)} (FORMAT PARQUET)`,
              );
            } else await copyFile(path, temp);
            files.push(await freeze(temp, root, ".parquet"));
          }
          const list = await parquetSource(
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
            ...(format === "csv" && { untyped }),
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

export const csv = (input: LocalInput, options: CsvOptions = {}) => local(input, "csv", options);
export const parquet = (input: LocalInput, options: Options = {}) =>
  local(input, "parquet", options);
