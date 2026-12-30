import { encodeDirectory } from "./directory-build.js";
import { checkLayout, type Layouts } from "./file-layout.js";
import { directoryName } from "./directory.js";
import { encodeEmpty } from "../../../../core/empty.js";
import { splitFiltered } from "./filter.js";
import { prefix, tableFolder, type Destination } from "../../../../core/host.js";
import { filesIn, open, type Layout, type Partition } from "./reader.js";
import { enforce } from "../../../../core/audit.js";
import type { DuckDBConnection } from "@duckdb/node-api";
import { existsSync, readdirSync, statSync, mkdirSync, renameSync, rmdirSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fit, shareLists, sharedFiles } from "./balance.js";
import { lookupPlan, batchPlan, filterPlan } from "./optimizer.js";
import { limitsOf } from "../../../../core/limits.js";
import { rangeIndex } from "./range-build.js";
import { parquetFiles } from "./inspect.js";
import { register } from "./udf.js";
import { size } from "./layout.js";
import { identifier, quoted } from "../../../../core/names.js";
import { layoutOf, type Tables } from "./plan.js";

const id = quoted;
function quote(s: string) {
  return s.replaceAll("'", "''");
}

/** Rows that one COPY writes. DuckDB holds them until it writes the files. */
const defaultBatchRows = 500_000;
// DuckDB keeps large values in memory while it sorts, so one sort of a table of large rows runs
// out of memory. Small rows spill to disk. See the same sizes in the sstable build.
/** Exported for tests, which lower the sizes to sort a small table the same way. */
export const sortSizes = { largeRow: 8 * 1024, largeTable: 512 * 1024 * 1024, sortBytes: 128 * 1024 * 1024 };

export type WritePlanner = typeof defaultPlanner;

// Connection-scoped setup. Reuse registered functions for CI reproduction,
// but keep every mutable placement decision scoped to one pass.
export function defaultPlanner({
  db,
  tables: selected,
  schema,
  destination,
  version,
  sourceBytes,
  logical,
  layouts = {},
  limits: configured = limitsOf(destination),
}: {
  db: DuckDBConnection;
  tables: Tables;
  schema: string;
  destination: Destination;
  version: string;
  sourceBytes?: number;
  logical?: Record<string, import("../../../../core/logical.js").LogicalSchema>;
  layouts?: Layouts;
  limits?: ReturnType<typeof limitsOf>;
}) {
  prefix(destination);
  const compression: NonNullable<Layout["zstd"]> = Object.create(null);
  for (const [name, { layout }] of Object.entries(layouts)) {
    if (!Object.hasOwn(selected, name)) throw Error("unknown layout override " + name);
    checkLayout(`layout of ${name}`, layout, ["buckets", "fileList", "zstdLevel"]);
    const table = selected[name];
    const split = table.kind === "sorted" || (table.kind === "hash" && table.buckets === "auto");
    if (layout.buckets !== undefined && !split)
      throw Error(
        `layout.buckets of ${name} requires files split by key with an automatic layout`,
      );
    if (layout.fileList !== undefined && table.kind !== "sorted")
      throw Error(`layout.fileList of ${name} requires a prefix search`);
  }
  for (const [name, t] of Object.entries(selected)) {
    const defaultLevel = t.filterBy || t.kind === "filtered" ? 9 : 3;
    const level = layouts[name]?.layout?.zstdLevel ?? defaultLevel;
    if (layouts[name]?.layout.zstdLevel !== undefined)
      console.warn("SDB layout override", name, { defaultLevel, level });
    compression[name] = { defaultLevel, level };
  }
  // V2 delta encoding compresses sorted posting ranks and lists of numbers.
  // Rows of lists differ in size, so limit a row group by bytes to bound the memory it takes.
  const codec = (name: string) => {
    const v2 = selected[name].list || selected[name].postings;
    return `zstd, compression_level ${compression[name].level}${v2 ? ", parquet_version v2, row_group_size_bytes '16MB'" : ""}`;
  };

  // Validate paths and the version before writing. Automatic counts are resolved below.
  const preview = layoutOf(selected, version, destination, () => 1);
  const sorted = Object.keys(selected).filter((name) => selected[name].kind === "sorted");
  preview.bounds = Object.fromEntries(sorted.map((name) => [name, []]));
  preview.allocation = Object.fromEntries(sorted.map((name) => [name, 0]));
  if (Object.keys(selected).length) open(preview, destination);
  const overrides = register(db);
  const warned = new Set<string>();

  return async function write({
    out,
    temp,
    prepared,
    copied = new Set(),
    verify: verifyRows,
    postingRows = {},
    reservedFiles = 0,
  }: {
    out: string;
    temp: string;
    prepared: Record<string, string>;
    /** Relations in prepared whose rows are already on this machine, in a fixed order. */
    copied?: ReadonlySet<string>;
    verify: boolean;
    /** Files already written by other plugins, taken from the same limit. */
    postingRows?: Record<string, number>;
    reservedFiles?: number;
  }) {
    const limits = { ...configured, maxFiles: configured.maxFiles - reservedFiles };
    const directoryCosts: Record<string, ReturnType<typeof encodeDirectory>["cost"]> =
      Object.create(null);
    const bucketOverrides: Record<string, { defaultBuckets: number; buckets: number }> =
      Object.create(null);
    const constrained: Record<string, { requested: number; planned: number }> = Object.create(null);
    let verifyMs = 0;
    const bounds: NonNullable<Layout["bounds"]> = Object.create(null);
    const codecs = { ...compression };
    const filtered: NonNullable<Layout["filtered"]> = Object.create(null);
    const directories: NonNullable<Layout["directories"]> = Object.create(null);
    const inline: NonNullable<Layout["bounds"]> = Object.create(null);
    const allocated: Record<string, number> = Object.create(null);
    const whole = new Map<string, string[]>();
    const filteredStats = new Map<string, { bytes: number; largest: number }>();
    prepared = { ...prepared };
    for (const [name, t] of Object.entries(selected)) {
      if (!t.filterBy) continue;
      const split = await splitFiltered(
        db,
        name,
        t,
        prepared,
        temp,
        limits.maxReadBytes,
        codec(name),
      );
      filtered[name] = split.routes;
      whole.set(name, split.whole);
      filteredStats.set(split.sub, split.stats);
    }
    const large: NonNullable<Layout["large"]> = Object.create(null);
    const empty: NonNullable<Layout["empty"]> = Object.create(null);
    /** Records the files that no row belongs to, from what is on disk. */
    function recordEmpty(name: string, t: Tables[string]) {
      if ((t.kind !== "hash" && t.kind !== "filtered") || t.buckets === "auto") return;
      const total = filesIn(t as Partition);
      const folder = out + "/" + tableFolder(name);
      const names = existsSync(folder) ? readdirSync(folder) : [];
      for (const [key, files] of t.kind === "hash"
        ? [[name, names] as const]
        : names.map((group) => [name + "/" + group, readdirSync(folder + "/" + group)] as const)) {
        const exists = new Set(files.map((file) => Number(file.slice(0, -".parquet".length))));
        if (Array.from({ length: total }, (_, i) => i).some((i) => !exists.has(i)))
          empty[key] = encodeEmpty(total, exists);
      }
    }
    const dedicated = new Map<string, string>();
    const partialTables = new Set<string>();
    const resolved = { ...selected };
    const automatic = (t: Tables[string]) => t.kind === "hash" && t.buckets === "auto";
    const priority = (t: Tables[string]) => {
      if (t.kind === "filtered" && t.buckets === "auto") return 1;
      if (t.secondary || t.kind === "sorted") return 3;
      return automatic(t) ? 2 : 0;
    };
    let filters = Object.values(selected).filter((t) => priority(t) === 1).length;
    let remaining = Object.values(selected).filter((t) => priority(t) === 2).length;
    let secondaryCount = Object.values(selected).filter((t) => priority(t) === 3).length;
    const checked: Record<string, number> = {};
    let count = 0;
    function account(n: number) {
      count++;
      enforce(
        { files: reservedFiles + count + 1, maxFile: n },
        { ...limits, maxFiles: limits.maxFiles + reservedFiles },
      );
    }
    /** Ranges of partition numbers with about batchRows rows each. */
    async function batches(from: string, column: string, batchRows = defaultBatchRows) {
      const counts = await db.runAndReadAll(
        `select ${column}::bigint, count(*) from ${from} group by 1 order by 1`,
      );
      const ranges: [first: bigint, last: bigint][] = [];
      let rows = batchRows;
      for (const [part, count] of counts.getRows() as [bigint, bigint][]) {
        if (rows >= batchRows) {
          ranges.push([part, part]);
          rows = 0;
        }
        ranges[ranges.length - 1][1] = part;
        rows += Number(count);
      }
      return ranges;
    }
    async function emit(table: string, t: Tables[string], view: boolean, stripe?: number) {
      if (t.kind === "filtered" && t.buckets === "auto") throw Error("unresolved filter");
      const hot = t.kind === "filtered" ? t : undefined;
      const key = t.kind === "hash" || t.kind === "sorted" ? t.key : undefined;
      const buckets = t.kind === "hash" && t.buckets !== "auto" ? t.buckets : undefined;
      const from = "sdb_input";

      const dest = out + "/" + tableFolder(table);
      mkdirSync(dirname(dest), { recursive: true });
      if (hot) {
        const col = id(hot.column);
        const [{ missing, bad }] = (
          await db.runAndReadAll(`select countif(${col} is null) as missing,
            countif(trim(cast(${col} as varchar))='') as bad from ${from}`)
        ).getRowObjects();
        if (Number(missing) && !hot.nullBucket) throw Error("missing filter value in " + table);
        if (Number(bad) && !hot.blankValues) throw Error("invalid or empty filter value");
      }
      if (
        key &&
        (
          await db.runAndReadAll(`select 1 from ${from} where ${id(key)} is null limit 1`)
        ).getRowObjects().length
      )
        throw Error(
          (t.kind === "sorted" ? "null prefix key" : "null hash key") +
            " " +
            table +
            "." +
            key +
            ". Filter out NULL keys or supply a non-null value.",
        );
      // Keep user columns even if they use DuckDB's filename or our partition name.
      const fields = new Set(
        (await db.runAndReadAll(`select * from ${from} limit 0`))
          .columnNames()
          .map((n) => n.toLowerCase()),
      );
      function unused(name: string) {
        while (fields.has(name)) name += "_";
        return name;
      }
      if (hot && fields.has("bucket")) throw Error("reserved filter column: bucket");
      const shard = unused("shard");
      const parts = hot ? [hot.group, "bucket"] : key ? [shard] : [];
      const valueExpr = hot && `cast(${id(hot.column)} as varchar)`;
      const expr = hot && `sdb_hash(${valueExpr},${size(hot.buckets)})`;
      // DuckDB does not keep the order of equal rows, and it differs between machines.
      // A source column named rowid hides DuckDB's own, so number the rows here instead.
      // A view has none either.
      const position = view || fields.has("rowid") ? unused("sdb_row") : "rowid";
      const numbered = position !== "rowid";
      const input = numbered
        ? `(select *, row_number() over () as ${position} from ${from})`
        : from;
      const all = numbered ? `* exclude(${position})` : "*";
      const sequence = [...(key ? [id(key)] : []), ...t.order, position].join(",");
      const kind = key ? logical?.[table]?.[key]?.kind : undefined;
      const udf =
        kind === "integer" || kind === "bigint" ? "integer" : overrides.size ? "lookup" : "hash";
      const extra = stripe
        ? `${all}, ((row_number() over (order by ${sequence}) - 1) // ${stripe})::int as ${id(shard)}`
        : hot
          ? `columns(lambda c: c not in ('bucket','${position}','${identifier(hot.group)}')),${id(hot.group)},${hot.nullBucket ? `case when ${valueExpr} is null then ${hot.buckets} else ${expr} end` : expr} as bucket`
          : key
            ? `${all},sdb_${udf}(${id(key)},${size(buckets!)}) as ${id(shard)}`
            : all;
      const sort = [...parts.map(id), sequence].join(",");
      const partition = parts.length ? ", partition_by (" + parts.map(id).join(",") + ")" : "";
      // Rows in order need no second sort: numbering them as they pass takes no temporary space.
      const query = stripe
        ? `select ${all}, ((row_number() over () - 1) // ${stripe})::int as ${id(shard)} from (select * from ${input} order by ${sequence})`
        : `select ${extra} from ${input} order by ${sort}`;
      const written: { path: string; bytes: number }[] = [];
      const copy = async (query: string) => {
        const stats = await db.runAndReadAll(
          `copy (${query}) to '${quote(dest)}${partition ? "" : ".parquet"}' (format parquet,compression ${partialTables.has(table) ? "snappy, row_group_size 2048" : codec(table)}${partition && partition + ", overwrite_or_ignore"}, return_stats)`,
        );
        const columns = stats.columnNames();
        const path = columns.indexOf("filename");
        const bytes = columns.indexOf("file_size_bytes");
        if (path < 0 || bytes < 0) throw Error("missing COPY statistics");
        for (let i = 0; i < stats.currentRowCount; i++)
          written.push({ path: String(stats.value(path, i)), bytes: Number(stats.value(bytes, i)) });
      };
      // The size of a row as JSON, from a sample. It only chooses how to sort, not what is written.
      const [[rowCount, rowBytes]] = (
        await db.runAndReadAll(
          `select (select count(*) from ${from}), coalesce(avg(__bytes), 0) from (select strlen(to_json(struct_pack(*columns(*)))::varchar) as __bytes from (select * from ${from} using sample reservoir(100 rows) repeatable (1)))`,
        )
      ).getRows();
      const wide =
        Number(rowBytes) >= sortSizes.largeRow &&
        Number(rowBytes) * Number(rowCount) >= sortSizes.largeTable;
      if (key && !hot && wide && !stripe) {
        // Sort some partitions at a time, each straight from the input.
        const part = `sdb_${udf}(${id(key)},${size(buckets!)})`;
        const each = Math.max(1, Math.floor(sortSizes.sortBytes / Number(rowBytes)));
        for (const [first, last] of await batches(`(select ${part} as p from ${from})`, "p", each))
          await copy(
            `select ${extra} from ${input} where ${part} between ${first} and ${last} order by ${sort}`,
          );
      } else if (partition) {
        // COPY with partition_by keeps another copy of all its rows. Sort them once, then write
        // some partitions at a time, so that only the sort needs space for the whole table.
        await db.run(`create temp table sdb_sorted as ${query}`);
        try {
          for (const [from, to] of await batches("sdb_sorted", id(parts[0])))
            await copy(`select * from sdb_sorted where ${id(parts[0])} between ${from} and ${to}`);
        } finally {
          await db.run("drop table sdb_sorted");
        }
      } else await copy(query);
      async function verify() {
        const t0 = performance.now();
        const pattern = dest + (hot ? "/*/*.parquet" : key ? "/*.parquet" : ".parquet");
        const filename = unused("filename");
        const bucket = `regexp_extract(${filename},'/([0-9]+)[.]parquet$',1)::bigint`;
        const restored = hot
          ? `* exclude(${filename}),regexp_extract(${filename},'/([0-9]+)/[0-9]+[.]parquet$',1)::int as ${id(hot.group)},${bucket}::int as bucket`
          : key
            ? `* exclude(${filename}),(${bucket}${stripe || overrides.size ? "" : " % " + buckets})::int as ${id(shard)}`
            : `* exclude(${filename})`;
        const source = `select ${extra} from ${input}`;
        // A table alias cannot stand for the row: a column with the same name would win.
        // Compare complete rows including the partition and multiplicity in one aggregation.
        const sql = `with expected as (${source}),
              actual as (select ${restored} from read_parquet('${quote(pattern)}', filename='${filename}', hive_partitioning=false)),
              combined as (
                select struct_pack(*columns(*)) as item, true as original from expected
                union all select struct_pack(*columns(*)) as item, false as original from actual
              ), counts as (
                select item, countif(original) as wanted, countif(not original) as found
                from combined group by item
              )
              select coalesce(sum(wanted),0) n, countif(wanted <> found) errors from counts`;
        const [r] = (await db.runAndReadAll(sql)).getRowObjects();
        if (Number(r.errors)) throw Error("row or path mismatch: " + table);
        checked[table] = Number(r.n);
        verifyMs += performance.now() - t0;
      }
      // COPY already lists every file. The independent audit still scans the actual directory.
      const leaves = new Set<string>();
      const groups = new Set<string>();
      for (const { path, bytes } of written) {
        const oversized =
          automatic(selected[table]) &&
          !t.batchSize &&
          !t.secondary &&
          !partialTables.has(table) &&
          bytes > limits.maxReadBytes;
        if (!oversized) account(bytes);
        if (!partition) continue;
        if (!path.startsWith(dest + "/") || !path.endsWith(".parquet"))
          throw Error("unexpected output path");
        const dirs = path
          .slice(dest.length + 1)
          .split("/")
          .slice(0, -1);
        const ids = dirs.map((dir, j) => {
          const [field, num, extra] = dir.split("=");
          if (field !== parts[j] || extra !== undefined || !/^[0-9]+$/.test(num ?? ""))
            throw Error("invalid partition " + dir);
          return num;
        });
        if (ids.length !== parts.length) throw Error(path);
        const file = dest + "/" + ids.join("/") + ".parquet";
        const leaf = dest + "/" + dirs.join("/");
        if (leaves.has(leaf)) throw Error("duplicate partition");
        leaves.add(leaf);
        if (hot && !groups.has(dirs[0])) {
          mkdirSync(dest + "/" + ids[0]);
          groups.add(dirs[0]);
        }
        if (oversized && key && buckets) {
          // Measure each key using the same whole-file encoding as a regular bucket.
          const input = `read_parquet('${quote(path)}', hive_partitioning=false)`;
          // DuckDB may otherwise mark nullable columns REQUIRED based on a single
          // bucket's statistics. This connection is private to the build.
          await db.run("set disabled_optimizers='statistics_propagation'");
          try {
            await db.run(`create temp table sdb_split as select * from ${input}`);
            // A file is no larger than its rows written as JSON plus the footer, so a key whose
            // rows are below half the limit as JSON fits. Writing every key to measure it takes
            // one COPY for each key, which never ends for a partition of many small keys.
            const sizes = (
              await db.runAndReadAll(
                `select ${id(key)}, sum(strlen(to_json(struct_pack(*columns(*)))::varchar)) * 2 > ${limits.maxReadBytes} from sdb_split group by 1 order by 1`,
              )
            ).getRows();
            const keys = sizes.map((row) => String(row[0]));
            const probed = sizes.filter((row) => row[1]).map((row) => String(row[0]));
            const moved: string[] = [];
            const own = (value: string, bytes: number) => {
              account(bytes);
              const number = Number(ids[0]) + (moved.length + 1) * buckets;
              (large[table] ??= Object.create(null))[value] = number;
              moved.push(value);
              dedicated.set(tableFolder(table) + "/" + number + ".parquet", value);
              renameSync(path, dest + "/" + number + ".parquet");
            };
            for (const value of probed) {
              // Reuse the temporary COPY path. Only oversized keys survive this probe.
              await db.run(
                `copy (select * from sdb_split where ${id(key)} = ?) to '${quote(path)}' (format parquet, compression ${codec(table)})`,
                [value],
              );
              const n = statSync(path).size;
              if (n > limits.maxReadBytes) own(value, n);
            }
            await rm(path, { force: true });
            while (moved.length < keys.length) {
              // Keep every other key in the original bucket. Parquet V2 permits
              // delta encoding without changing the row order or the read path.
              // V2 can also be larger. A key left alone keeps V1, in which it was measured to fit.
              const encoding = keys.length - moved.length > 1 ? "v2" : "v1";
              const where = moved.length
                ? `where ${id(key)} not in (${moved.map(() => "?").join(",")})`
                : "";
              await db.run(
                `copy (select * from sdb_split ${where}) to '${quote(file)}' (format parquet, compression ${codec(table)}, parquet_version ${encoding})`,
                moved,
              );
              const rest = statSync(file).size;
              if (rest <= limits.maxReadBytes) {
                account(rest);
                break;
              }
              // Keys that each fit can be too large together. A key at least as large as a
              // planned partition, by its share of the rows, moves to its own file until the
              // others fit. Without such a key the partitions are too few, and the size check
              // stops the build.
              const most = await db.runAndReadAll(
                `select ${id(key)}, count(*) * ${rest * 4} >= sum(count(*)) over () * ${limits.maxReadBytes} from sdb_split ${where} group by 1 order by count(*) desc, 1 limit 1`,
                moved,
              );
              const [found, heavy] = most.getRows()[0];
              if (!heavy) {
                account(rest);
                break;
              }
              const value = String(found);
              await rm(file);
              await db.run(
                `copy (select * from sdb_split where ${id(key)} = ?) to '${quote(path)}' (format parquet, compression ${codec(table)})`,
                [value],
              );
              own(value, statSync(path).size);
            }
            continue;
          } finally {
            await db.run("reset disabled_optimizers");
            await db.run("drop table if exists sdb_split");
          }
        }
        renameSync(path, file);
      }
      // Remove only empty Hive directories after all files have moved.
      for (const leaf of leaves) rmdirSync(leaf);
      for (const group of groups) rmdirSync(dest + "/" + group);
      if (
        partition &&
        !written.length &&
        !(await db.runAndReadAll("select 1 from " + from + " limit 1")).getRowObjects().length
      ) {
        if (verifyRows) checked[table] = 0;
        return;
      }
      if (t.kind === "sorted") {
        // Parquet writers can omit or truncate long string statistics. Read the
        // key column from the finished files rather than trusting footer bounds.
        const filename = unused("filename");
        const stats =
          await db.runAndReadAll(`select regexp_extract(${filename},'/([0-9]+)[.]parquet$',1)::int as part,
          min(${id(t.key)}),max(${id(t.key)}) from read_parquet('${quote(dest)}/*.parquet',
          filename='${filename}', hive_partitioning=false) group by 1 order by 1`);
        for (const [part, min, max] of stats.getRows()) {
          if (part !== bounds[table].length || typeof min !== "string" || typeof max !== "string")
            throw Error("invalid prefix bounds " + table);
          bounds[table].push({ min, max });
        }
      }
      // Only the candidate can be published. The second build must reproduce
      // its entire verified inventory (including paths and manifest) or fail.
      if (verifyRows) await verify();
    }

    const relation = (name: string) =>
      Object.hasOwn(prepared, name) ? id(prepared[name]) : `c.${id(schema)}.${id(name)}`;
    async function measure(name: string, from: string) {
      // A catalog relation need not expose Parquet metadata. Bound the probe.
      const sample = temp + "/sample.parquet";
      const stats = await db.runAndReadAll(
        `copy (select * from ${from} limit 65536) to '${quote(sample)}' (format parquet,compression ${codec(name)},return_stats)`,
      );
      const total = await db.runAndReadAll(`select count(*) from ${from}`);
      const rows = Number(total.value(0, 0));
      const bytes = rows
        ? Math.ceil(
            (Number(stats.getRowObjects()[0].file_size_bytes) * rows) / Math.min(rows, 65536),
          )
        : 0;
      await rm(sample, { force: true });
      return { rows, bytes };
    }
    /** Files of a balanced table, and for postings the longest list that shares them. */
    async function balanced(
      name: string,
      t: Tables[string],
      rows: number,
      planned: number,
      slots: number,
      override?: number,
    ): Promise<{ files: number; own?: number; ideal: number; total: number }> {
      const probe = temp + "/balance.parquet";
      const fitted = (from: string, key: string) =>
        fit(async (limit) => {
          const stats = await db.runAndReadAll(
            `copy (select * from ${from} order by hash(${key}), ${key}, ${t.order.length ? t.order.join(",") : "1"} limit ${limit}) to '${quote(probe)}' (format parquet, compression ${codec(name)}, return_stats)`,
          );
          const [{ file_size_bytes, count }] = stats.getRowObjects();
          await rm(probe, { force: true });
          return { bytes: Number(file_size_bytes), rows: Number(count) };
        });
      const whole = { files: planned, ideal: planned, total: planned };
      if (t.kind !== "hash") throw Error("expected hash table " + name);
      if (!t.postings) {
        const sizes = await fitted("sdb_input", id(t.key));
        if (!sizes) return whole;
        const ideal = Math.max(planned, sharedFiles(rows, sizes));
        const files = Math.min(ideal, 2 ** Math.floor(Math.log2(slots)));
        return { files, ideal, total: files };
      }
      const batch = t.postings.rows === "auto" ? postingRows[name] : t.postings.rows;
      const dictionary = relation(t.postings.dictionary);
      const counts = await db.runAndReadAll(`select df, count(*) from ${dictionary} group by 1 order by 1`);
      const lists = counts.getRows().map(([df, count]) => [Number(df), Number(count)] as const);
      const short = `(select i.* from sdb_input i join ${dictionary} d on i.${id(t.key)} = '0:' || d.g where d.df <= ${batch})`;
      const sizes = await fitted(short, id(t.key));
      if (!sizes) return whole;
      const least = (bytes: number) => batchPlan(bytes, slots, limits, 1).buckets;
      const plan = shareLists(lists, sizes, batch, slots, least);
      if (override === undefined) return plan;
      return { ...shareLists(lists, sizes, batch, slots, least, override), files: plan.files };
    }
    const knownBytes = (t: Tables[string]) =>
      t.kind === "sorted" || t.batchSize || t.secondary ? undefined : sourceBytes;
    const wanted = (t: Tables[string], bytes: number) =>
      (t.batchSize
        ? batchPlan(bytes, Number.MAX_SAFE_INTEGER, limits, t.batchSize)
        : lookupPlan(bytes, Number.MAX_SAFE_INTEGER, limits.maxFile, limits.maxReadBytes)
      ).buckets;

    // Each table may take an equal share of the slots left. Start with the smallest demand,
    // so that unused slots reach the larger tables in any declaration order.
    const demand: Record<string, number> = Object.create(null);
    for (const [name, t] of Object.entries(selected)) {
      const group = priority(t);
      if (group === 1) demand[name] = filteredStats.get(name)?.bytes ?? 0;
      else if (group === 2 ? remaining > 1 : group === 3 && secondaryCount > 1)
        demand[name] =
          layouts[name]?.layout.buckets ??
          wanted(t, knownBytes(t) ?? (await measure(name, relation(name))).bytes);
    }

    // Write a paged dictionary only after its posting files have been assigned.
    const dictionaries = new Set(
      Object.values(selected).flatMap((t) => t.postings ? [t.postings.dictionary] : []),
    );
    // Reserve the manifest and account for fixed outputs before dividing remaining slots.
    for (const [name, t] of Object.entries(selected).sort(
      ([x, a], [y, b]) =>
        priority(a) - priority(b) ||
        Number(dictionaries.has(x)) - Number(dictionaries.has(y)) ||
        (demand[x] ?? 0) - (demand[y] ?? 0) || (x < y ? -1 : 1),
    )) {
      // Materialize one table so verification never scans remote data a second time.
      // Rows that are already here are not copied again: large tables would fill the disk.
      const view = Object.hasOwn(prepared, name) && copied.has(prepared[name]);
      await db.run(
        `create temp ${view ? "view" : "table"} sdb_input as select * from ${relation(name)}`,
      );
      try {
        if (t.kind === "filtered" && t.buckets === "auto") {
          const stats = filteredStats.get(name);
          if (!stats) throw Error("missing filter statistics " + name);
          const col = id(t.column);
          const group = id(t.group);
          const [[values, groups, missing]] = (
            await db.runAndReadAll(`select count(distinct ${col}),
              count(distinct ${group}) filter (where ${col} is not null),
              count(distinct ${group}) filter (where ${col} is null) from sdb_input`)
          ).getRows();
          // Reserve one share for the other automatic tables together.
          const shares = filters + Number(remaining + secondaryCount > 0);
          const slots = Math.floor((limits.maxFiles - count - 1) / shares);
          filters--;
          const { requested, buckets } = filterPlan(
            {
              ...stats,
              values: Number(values),
              groups: Number(groups),
              nullGroups: Number(missing),
            },
            slots,
            limits,
          );
          resolved[name] = { ...t, buckets };
          if (buckets < requested) constrained[name] = { requested, planned: buckets };
        }
        let sortedPlan: { stripe: number; slots: number; ideal: number; rows: number } | undefined;
        if (t.kind === "sorted" || (t.kind === "hash" && t.buckets === "auto")) {
          let totalRows = 0;
          let bytes = knownBytes(t);
          if (bytes === undefined) {
            const measured = await measure(name, "sdb_input");
            totalRows = measured.rows;
            bytes = measured.bytes;
          }
          const available = limits.maxFiles - count - 1;
          const slots =
            priority(t) === 3
              ? Math.floor(available / secondaryCount)
              : Math.floor((available - secondaryCount) / remaining);
          const planned = t.batchSize
            ? batchPlan(bytes, slots, limits, t.batchSize)
            : lookupPlan(bytes, slots, limits.maxFile, limits.maxReadBytes, limits.range);
          const override = layouts[name]?.layout.buckets;
          const overridden = (defaultBuckets: number, buckets: number) => {
            if (buckets > slots)
              throw Error(
                `layout.buckets of ${name}: ${buckets} > ${slots} allocated files. Reduce or remove this override.`,
              );
            bucketOverrides[name] = { defaultBuckets, buckets };
            if (!warned.has(name)) {
              warned.add(name);
              console.warn("SDB bucket override", name, bucketOverrides[name]);
            }
          };
          const wantedBuckets = wanted(t, bytes);
          const requested = t.kind === "sorted" ? (override ?? wantedBuckets) : wantedBuckets;
          if (t.kind === "sorted") {
            if (override !== undefined) overridden(Math.min(slots, wantedBuckets), override);
            const stripe = Math.max(1, Math.ceil(totalRows / Math.min(slots, requested)));
            const ideal = totalRows ? Math.ceil(totalRows / Math.ceil(totalRows / requested)) : 0;
            sortedPlan = { stripe, slots, ideal, rows: totalRows };
            secondaryCount--;
          } else {
            const balance = t.balanced
              ? await balanced(name, t, totalRows, planned.buckets, slots, override)
              : undefined;
            const { buckets: defaultBuckets, partial } =
              balance ? { buckets: balance.files, partial: false }
              : t.secondary && planned.partial
                ? { buckets: 2 ** Math.floor(Math.log2(slots)), partial: false }
                : planned;
            const buckets = override ?? defaultBuckets;
            if (override !== undefined) overridden(defaultBuckets, buckets);
            if (balance ? balance.total < balance.ideal : defaultBuckets < requested && buckets < requested)
              constrained[name] = balance
                ? { requested: balance.ideal, planned: balance.total }
                : { requested, planned: buckets };
            if (t.postings && buckets < slots) {
              // Give each batch of a frequent term its own file, including its short tail.
              // The dictionary already counts candidates, so avoid scanning postings again.
              const { dictionary } = t.postings;
              const rows = t.postings.rows === "auto" ? postingRows[name] : t.postings.rows;
              if (!rows) throw Error("missing batch size for " + name);
              const longest = balance?.own ?? rows;
              const terms = await db.runAndReadAll(
                `select g, df from ${relation(dictionary)} where df > ${longest} order by df desc, g limit ${slots - buckets}`,
              );
              for (const [term, df] of terms.getRows()) {
                const chunks = Math.ceil(Number(df) / rows);
                if (chunks > slots - buckets - overrides.size) continue;
                for (let i = 0; i < chunks; i++)
                  overrides.set(i + ":" + term, buckets + overrides.size);
              }
              // With one hash bucket every shared key maps to zero. Dedicated
              // files start at one or higher and are consecutive for each term.
              if (overrides.size)
                await db.run(`update ${relation(dictionary)}
                  set first_file = nullif(sdb_lookup('0:' || g, 1), 0) where df > ${longest}`);
            } else if (t.batchSize === 1 && bytes && buckets < slots) {
              // Estimate skew from actual posting counts (not document frequency).
              const items = t.list ? `sum(len(${id(t.list)}))` : "count(*)";
              const total = t.list
                ? Number((await db.runAndReadAll(`select ${items} from sdb_input`)).value(0, 0))
                : totalRows;
              const threshold = Math.max(
                1,
                Math.floor((total * (limits.maxReadBytes / 4)) / bytes),
              );
              const column = id(t.key);
              const keys = await db.runAndReadAll(
                `select ${column} from sdb_input group by 1 having ${items}>${threshold} order by ${items} desc, 1 limit ${slots - buckets}`,
              );
              for (const [key] of keys.getRows())
                overrides.set(String(key), buckets + overrides.size);
              if (overrides.size) large[name] = Object.fromEntries(overrides);
            }
            if (partial) {
              if (layouts[name]?.layout.zstdLevel !== undefined)
                throw Error(name + " uses Snappy ranges; remove zstdLevel");
              delete codecs[name];
              partialTables.add(name);
            }
            resolved[name] = { ...t, buckets };
            if (t.secondary) secondaryCount--;
            else remaining--;
          }
        }
        const table = resolved[name];
        const own = whole.get(name);
        if (own?.length && table.kind === "hash" && table.buckets !== "auto") {
          for (const key of own)
            if (!overrides.has(key)) overrides.set(key, table.buckets + overrides.size);
          large[name] = Object.fromEntries(overrides);
        }
        const before = count;
        if (sortedPlan) {
          const { slots, ideal, rows } = sortedPlan;
          let stripe = sortedPlan.stripe;
          // Inline bounds consume no additional slots. Fit mandatory external pages too.
          for (;;) {
            bounds[name] = [];
            await emit(name, table, view, stripe);
            const { data, info, cost } = encodeDirectory(
              bounds[name],
              version,
              limits.maxFile,
              slots - bounds[name].length,
              layouts[name]?.layout.fileList,
              name,
            );
            const capacity = slots - data.length;
            if (info.files <= capacity) {
              allocated[name] = info.files;
              if (info.files < ideal) constrained[name] = { requested: ideal, planned: info.files };
              for (const [i, page] of data.entries()) {
                account(page.length);
                await writeFile(out + "/" + directoryName(name, i), page);
              }
              if (data.length) directories[name] = info;
              else inline[name] = bounds[name];
              directoryCosts[name] = cost;
              if (cost.baseline) console.warn("SDB directory override", name, cost);

              break;
            }
            if (info.files <= 1) throw Error("file count budget");
            count = before;
            await rm(out + "/" + tableFolder(name), { recursive: true, force: true });
            stripe = Math.ceil(rows / Math.max(1, capacity));
          }
        } else {
          await emit(name, table, view);
          allocated[name] = count - before;
          recordEmpty(name, table);
        }
      } finally {
        overrides.clear();
        await db.run(`drop ${view ? "view" : "table"} sdb_input`);
      }
    }
    const manifest = layoutOf(resolved, version, destination);
    if (Object.keys(directories).length) manifest.directories = directories;
    if (Object.keys(inline).length) manifest.bounds = inline;
    manifest.allocation = allocated;
    manifest.zstd = codecs;
    if (Object.keys(postingRows).length) manifest.postingRows = postingRows;
    if (Object.keys(filtered).length) manifest.filtered = filtered;
    if (Object.keys(empty).length) manifest.empty = empty;
    if (Object.keys(large).length) manifest.large = large;
    function checkFile(name: string, path: string, data: Uint8Array) {
      if (!selected[name]) throw Error("unexpected table " + name);
      if (!automatic(selected[name]) || selected[name].batchSize || selected[name].secondary)
        return;
      if (!partialTables.has(name)) {
        const t = resolved[name];
        if (t.kind !== "hash" || t.buckets === "auto") throw Error("unresolved table");
        const own = dedicated.get(path);
        if (own !== undefined) {
          const { groups } = rangeIndex(data, t.key);
          if (
            !groups.length ||
            groups.some((g) => g.min !== own || g.max !== own)
          )
            throw Error("dedicated key mismatch: " + path);
        } else if (data.length > limits.maxReadBytes)
          throw Error(
            "lookup byte budget: " +
              path +
              " " +
              data.length +
              " > destination.limits.maxReadBytes=" +
              limits.maxReadBytes +
              ". Increase buckets (now " +
              t.buckets +
              ") or raise limits.maxReadBytes in sdb.config.ts.",
          );
        return;
      }
      const t = resolved[name];
      if (t.kind !== "hash") throw Error("expected hash table");
      const index = rangeIndex(data, t.key);
      // A key may span more than one adjacent group. Count its complete range.
      let first = 0;
      for (const [i, g] of index.groups.entries()) {
        if (!i || index.groups[i - 1].max !== g.min) first = i;
        const start = index.groups[first];
        const length = g.offset + g.length - start.offset;
        // Sorted min/max prove whether all bytes in the run belong to this key.
        if (length > limits.maxReadBytes && start.min !== g.max)
          throw Error(
            "lookup byte budget: " +
              path +
              " " +
              length +
              " > destination.limits.maxReadBytes=" +
              limits.maxReadBytes,
          );
        if (g.min !== g.max) first = i;
      }
      const ranges = (manifest.ranges ??= {});
      const entries = (ranges[name] ??= {});
      entries[path.slice(path.lastIndexOf("/") + 1, -".parquet".length)] = index;
    }
    const { columns, inspect } = parquetFiles(checkFile);
    return {
      manifest,
      inspect,
      columns,
      count,
      checked,
      verifyMs,
      constrained,
      directoryCosts,
      bucketOverrides,
    };
  };
}
