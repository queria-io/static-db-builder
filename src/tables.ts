import { writeAssets } from "./assets.js";
import { directoryName } from "./planner/directory.js";
import { createHash } from "node:crypto";
import { writeJson } from "./planner/json-build.js";
import {
  assertReadable,
  currentKey,
  revisionRoot,
  prefix,
  targetPlugin,
  type Target,
} from "./target.js";
import { scan, compare, enforce } from "./audit.js";
import type { DuckDBConnection } from "@duckdb/node-api";
import { readFile, mkdir, rename, writeFile, rm, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { limitsOf } from "./planner/optimizer.js";
import { identifier } from "./planner/layout.js";
import type { Tables } from "./search.js";
import { defaultPlanner, type WritePlanner } from "./planner/write.js";

type Summary = { fileBudget: { limit: number; used: number; constrained: object } };

// The caller attaches a read-only catalog as c. Sort expressions come from trusted code.
export async function build(
  db: DuckDBConnection,
  tables: Tables,
  schema: string,
  root: string,
  version: string,
  created_at: string | null,
  options: {
    destination: Target;
    assets?: Record<string, import("./engine.js").AssetEngine>;
    logical?: Record<string, import("./logical.js").LogicalSchema>;
    format?: "json" | "parquet";
    planner?: WritePlanner;
    overrides?: import("./planner/write.js").Overrides;
    sourceBytes?: number;
    available?: ReadonlySet<string>;
    prepare?: (selected: Tables) => Promise<Record<string, string>>;
    columns?: Record<string, readonly (readonly string[])[]>;
    replay?: (directory: string, unlimited: boolean) => Promise<import("./check.js").Sample[]>;
    beforeSwitch?: (directory: string) => Promise<void>;
    /** Receives the audit summary instead of the log. */
    report?: (summary: Summary) => void;
  },
) {
  if (options.format !== undefined && !["json", "parquet"].includes(options.format))
    throw Error("Choose format json or parquet");
  const target = resolve(root);
  if (!version || /[?*[\]]/.test(target)) throw Error("invalid output");
  const available =
    options.available ??
    new Set(
      (
        await db.runAndReadAll(
          "select table_name from information_schema.tables where table_catalog='c' and table_schema='" +
            identifier(schema) +
            "'",
        )
      )
        .getRowObjects()
        .map((r) => r.table_name),
    );
  const selected = Object.fromEntries(
    Object.entries(tables).filter(([name, t]) => available.has(name) || !t.optional),
  );
  if (Object.keys(options.assets ?? {}).length && Object.hasOwn(selected, "assets"))
    throw Error("reserved table name assets");
  const { destination } = options;
  const limits = limitsOf(destination);
  const ci = process.env.SDB_CI_REPRODUCE === "1" && process.env.CI === "true";
  const folder = prefix(destination);
  const file = destination.manifest;
  const write = (options.planner ?? defaultPlanner)({
    db,
    tables: selected,
    limits: { ...limits },
    schema,
    destination,
    version,
    sourceBytes: options.sourceBytes,
    layouts: options.overrides,
    logical: options.logical,
  });
  await mkdir(target, { recursive: true });
  const temp = await mkdtemp(target + "/.candidate-");
  const out = temp + "/first";
  let previousInput: Record<string, string> = {};
  async function pass(out: string, mode: "candidate" | "reproduction" | "unlimited") {
    const start = performance.now();
    await mkdir(out);
    const unlimited = mode === "unlimited";
    const prepared = unlimited ? previousInput : ((await options.prepare?.(selected)) ?? {});
    previousInput = prepared;
    const {
      manifest,
      checkFile,
      count,
      checked,
      verifyMs,
      constrained,
      directoryCosts,
      bucketOverrides,
    } = await write({
      out,
      temp,
      prepared,
      unlimited,
      verify: ci && mode === "candidate",
    });
    if (manifest.version !== version) throw Error("unexpected manifest version");
    const directories = Object.fromEntries(
      Object.entries(manifest.directories ?? {}).flatMap(([name, dir]) =>
        dir.pages.map((page, i) => [directoryName(destination, name, i), page.bytes]),
      ),
    );
    const native = await writeAssets(db, out, options.assets ?? {}, manifest, limits);
    let audit = scan(out, file, checkFile, directories, false, native);
    const physical = audit.columns;
    const logical = Object.fromEntries(
      Object.entries(options.logical ?? {}).filter(([name]) => Object.hasOwn(selected, name)),
    );
    if (Object.keys(logical).length) {
      manifest.logical = logical;
      manifest.sdb = 4;
      manifest.format = options.format ?? "parquet";
    }
    if (manifest.ranges && !limits.range) throw Error("target does not support range reads");
    assertReadable(destination, manifest);
    if (options.format === "json") {
      for (const [name, t] of Object.entries(selected)) {
        if (t.kind === "plain" && file === name + ".json")
          throw Error("JSON table conflicts with destination.manifest: " + file);
        if (!logical[name]) throw Error("Declare logical columns for JSON output: " + name);
      }
      if (!manifest.logical) throw Error("JSON output requires logical columns");
      await writeJson(
        out,
        [...audit.inventory.keys()].filter((path) => !native.has(path)),
        manifest,
        limits.maxReadBytes,
      );
      audit = scan(out, file, undefined, directories, true, native);
    }
    const columns: Record<string, readonly (readonly string[])[]> = {};
    for (const name of Object.keys(selected)) {
      const fields = physical[name] ?? options.columns?.[name] ?? [];
      if (options.columns && JSON.stringify(options.columns[name]) !== JSON.stringify(fields))
        throw Error("incompatible columns " + name);
      columns[name] = fields;
    }
    // Include the manifest itself, including the decimal digits of the total.
    const digest = createHash("sha256").update(JSON.stringify({ manifest, columns, created_at }));
    for (const path of [...audit.inventory.keys()].sort())
      digest.update(path + "\0" + audit.inventory.get(path));
    const revision = digest.digest("hex");
    const { bytes, files } = audit.finish("");
    const encode = (total: number) =>
      JSON.stringify({ ...manifest, revision, columns, created_at, bytes: total, files });
    let body = encode(bytes);
    while (body !== encode(bytes + Buffer.byteLength(body)))
      body = encode(bytes + Buffer.byteLength(body));
    await writeFile(out + "/" + file, body);
    const metrics = audit.finish(body);
    enforce(metrics, unlimited ? { ...limits, maxFiles: Number.MAX_SAFE_INTEGER } : limits);
    if (metrics.files !== count + native.size + 1) throw Error("unexpected output count");
    return {
      inventory: audit.inventory,
      revision,
      prefixPreload: Object.keys(manifest.directories ?? {}).sort(),
      assetLayouts: manifest.assetLayouts,
      budget: {
        limit: limits.maxFiles,
        used: metrics.files,
        manifest: 1,
        directories: Object.keys(directories).length,
        allocation: manifest.allocation,
        constrained,
        directoryCosts,
        bucketOverrides,
      },
      checked,
      count: metrics.files,
      bytes: metrics.bytes,
      metrics: {
        ...metrics,
        seconds: (performance.now() - start) / 1000,
        verifySeconds: verifyMs / 1000,
        maxRSSKiB: process.resourceUsage().maxRSS,
      },
    };
  }
  try {
    const first = await pass(out, "candidate");
    if (!options.report) console.log("SDB pass 1", first.metrics.seconds);
    const second = ci ? await pass(temp + "/second", "reproduction") : null;
    const differentFiles = second ? compare(first.inventory, second.inventory) : null;
    const samples = await options.replay?.(out, false);
    const reduced = Object.keys(first.budget.constrained).length > 0;
    let increasedQueries: number | null = reduced && !samples ? null : 0;
    if (reduced && samples) {
      // Replay the same input with only the file cap removed. Never publish this tree.
      const alternate = temp + "/unlimited";
      await pass(alternate, "unlimited");
      const other = await options.replay!(alternate, true);
      if (other.length !== samples.length || samples.some((q, i) => q.answer !== other[i].answer))
        throw Error("file budget comparison changed answers");
      increasedQueries = samples.filter((q, i) => q.bytes > other[i].bytes).length;
    }
    const summary = {
      target: limits,
      assetLayouts: first.assetLayouts,
      fileBudget: { ...first.budget, queries: samples?.length ?? 0, increasedQueries },
      passes: second ? [first.metrics, second.metrics] : [first.metrics],
      differentFiles,
      checked: first.checked,
    };
    if (options.report) options.report(summary);
    else console.log("SDB audit", JSON.stringify(summary));
    await options.beforeSwitch?.(out);
    const current = target + "/" + folder;
    const backup = out + ".previous";
    await mkdir(resolve(current, ".."), { recursive: true });
    let moved = false;
    try {
      await rename(current, backup);
      moved = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    try {
      await rename(out, current);
    } catch (e) {
      if (moved) await rename(backup, current);
      throw e;
    }
    if (moved) await rm(backup, { recursive: true });
    type Put = (key: string, data: Uint8Array) => Promise<unknown>;
    async function publish(put: Put) {
      if (!("version" in destination.pin) || destination.pin.version !== version)
        throw Error("invalid publication version");
      const { revision, prefixPreload, inventory } = first;
      const base = revisionRoot(revision) + folder + "/";
      for (const [name, digest] of inventory) {
        const bytes = await readFile(resolve(current, name));
        if (createHash("sha256").update(bytes).digest("hex") !== digest)
          throw Error("build changed before publication: " + name);
        await put(base + name, bytes);
      }
      const pointer = Buffer.from(JSON.stringify({ version, revision, prefixPreload }));
      if (pointer.length > limits.maxFile) throw Error("current.json exceeds file size limit");
      await put(currentKey, pointer);
    }
    return {
      count: first.count,
      bytes: first.bytes,
      ...(targetPlugin(destination.host).delivery === "versioned" && { publish }),
      ...summary,
    };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
