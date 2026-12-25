import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { compare, enforce, scan } from "./audit.js";
import { destinationOf, type Engine, type EngineBuilder, type Limits, type Written } from "./engine.js";
import { limitsOf } from "./limits.js";
import { encodePointer, manifestFormat, type Manifest, type Selected } from "./transport.js";
import { buildFolder, currentKey, prefix, revisionRoot, checkHost, type Destination } from "./host.js";

/** A checked build, and what is needed to copy it to its destination. */
export type Publication = Selected & {
  count: number;
  bytes: number;
  /** Paths at the destination. */
  paths: readonly string[];
  /** Throws when the file is no longer the one that was checked. */
  read(path: string): Promise<Uint8Array>;
};

export type EngineBuild = { engine: Pick<Engine, "name" | "format">; builder: EngineBuilder };
type Constrained = NonNullable<Written["constrained"]>;
export type Report = (summary: { fileBudget: { limit: number; constrained: Constrained } }) => void;

/** Write every engine to a new directory, check it, and replace the previous index at once. */
export async function release(
  db: DuckDBConnection,
  root: string,
  version: string,
  createdAt: string | null,
  options: {
    destination: Destination;
    engines: readonly EngineBuild[];
    /** Rows of a table, as a relation name. */
    rows: (table: string) => string;
    /** Relations of rows that are already copied to the build, in a fixed order. */
    copied?: ReadonlySet<string>;
    /** Runs before every pass that reads the source. */
    prepare?: () => Promise<void>;
    sourceBytes?: number;
    replay?: (directory: string) => Promise<import("./check.js").Sample[]>;
    beforeSwitch?: (directory: string) => Promise<void>;
    /** Receives the audit summary instead of the log. */
    report?: Report;
  },
) {
  const target = resolve(root);
  if (!version || /[?*[\]]/.test(target)) throw Error("invalid output");
  const { destination } = options;
  const limits = limitsOf(destination);
  const ci = process.env.SDB_CI_REPRODUCE === "1" && process.env.CI === "true";
  const folder = prefix(destination);
  const file = destination.manifest;
  if (!options.engines.length) throw Error("missing indexes");
  // Engines with a fixed number of files write first. The others divide up what is left.
  const writers = await Promise.all(
    [...options.engines]
      .sort((a, b) => Number(!!a.builder.adjustsFiles) - Number(!!b.builder.adjustsFiles))
      .map(async ({ engine, builder }) => ({
        engine,
        write: await builder.start({
          db,
          destination: destinationOf(destination, engine.name),
          version,
          limits: { ...limits },
          sourceBytes: options.sourceBytes,
        }),
      })),
  );
  await mkdir(target, { recursive: true });
  const temp = await mkdtemp(target + "/.candidate-");
  const out = temp + "/first";
  async function pass(out: string, mode: "candidate" | "reproduction") {
    const start = performance.now();
    await mkdir(out);
    await options.prepare?.();
    const written = new Map<string, Written>();
    let usedFiles = 1;
    for (const [i, { engine, write }] of writers.entries()) {
      const dir = join(out, engine.name);
      await mkdir(dir);
      const result = await write({
        out: dir,
        temp,
        rows: options.rows,
        copied: options.copied,
        usedFiles,
        verify: ci && mode === "candidate",
      });
      written.set(engine.name, result);
      usedFiles += result.count ?? 0;
      const next = writers[i + 1]?.engine.name;
      if (next && usedFiles >= limits.maxFiles)
        throw Error(
          `file count budget: ${usedFiles} files up to ${engine.name} leave none for ${next}. The limit is ${limits.maxFiles}`,
        );
    }
    const expected: Record<string, number> = {};
    for (const [name, result] of written)
      for (const [path, bytes] of Object.entries(result.expected ?? {}))
        expected[name + "/" + path] = bytes;
    const audit = scan(
      out,
      file,
      (path, data) => {
        const [name] = path.split("/", 1);
        const result = written.get(name);
        if (!result) throw Error("unexpected file " + path);
        const group = result.inspect?.(path.slice(name.length + 1), data);
        return group === undefined ? null : name + "/" + group;
      },
      expected,
    );
    const manifest: Manifest = {
      format: manifestFormat,
      sourceVersion: version,
      engines: Object.fromEntries(
        writers.map(({ engine: { name, format } }) => [
          name,
          { format, metadata: written.get(name)!.metadata() },
        ]),
      ),
    };
    // Include the manifest itself, including the decimal digits of the total.
    const digest = createHash("sha256").update(JSON.stringify({ manifest, createdAt }));
    for (const path of [...audit.inventory.keys()].sort())
      digest.update(path + "\0" + audit.inventory.get(path));
    const revision = digest.digest("hex");
    const { bytes, files } = audit.finish("");
    const encode = (total: number) =>
      JSON.stringify({ ...manifest, sourceCreatedAt: createdAt, revision, bytes: total, files });
    let body = encode(bytes);
    while (body !== encode(bytes + Buffer.byteLength(body)))
      body = encode(bytes + Buffer.byteLength(body));
    await writeFile(out + "/" + file, body);
    if (checkHost(destination.host).delivery === "bundled") {
      const folder = join(out, buildFolder(revision));
      await mkdir(folder);
      for (const { engine } of writers) await rename(join(out, engine.name), join(folder, engine.name));
    }
    const metrics = audit.finish(body);
    enforce(metrics, limits);
    if (metrics.files !== usedFiles) throw Error("unexpected output count");
    const results = [...written.values()];
    const preload = Object.fromEntries(
      [...written].flatMap(([name, r]) => (r.preload?.length ? [[name, r.preload]] : [])),
    );
    return {
      inventory: audit.inventory,
      revision,
      preload,
      budget: {
        limit: limits.maxFiles,
        used: metrics.files,
        manifest: 1,
        constrained: Object.assign({}, ...results.map((r) => r.constrained)) as Constrained,
      },
      details: Object.fromEntries(
        [...written].flatMap(([name, r]) => (r.details ? [[name, r.details]] : [])),
      ),
      checked: Object.assign({}, ...results.map((r) => r.checked)) as Record<string, number>,
      count: metrics.files,
      bytes: metrics.bytes,
      metrics: {
        ...metrics,
        seconds: (performance.now() - start) / 1000,
        verifySeconds: results.reduce((n, r) => n + (r.verifyMs ?? 0), 0) / 1000,
        maxRSSKiB: process.resourceUsage().maxRSS,
      },
    };
  }
  try {
    const first = await pass(out, "candidate");
    if (!options.report) console.log(`SDB pass 1 ${first.metrics.seconds}`);
    const second = ci ? await pass(temp + "/second", "reproduction") : null;
    const differentFiles = second ? compare(first.inventory, second.inventory) : null;
    const samples = await options.replay?.(out);
    const summary = {
      limits,
      engines: first.details,
      fileBudget: { ...first.budget, queries: samples?.length ?? 0 },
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
    const { revision, preload, inventory } = first;
    const base = revisionRoot(revision) + folder + "/";
    const publication: Publication = {
      sourceVersion: version,
      revision,
      preload,
      count: first.count,
      bytes: first.bytes,
      paths: [...inventory.keys()].map((name) => base + name),
      async read(path) {
        const name = path.slice(base.length);
        const bytes = await readFile(resolve(current, name));
        if (createHash("sha256").update(bytes).digest("hex") !== inventory.get(name))
          throw Error("build changed before publication: " + name);
        return bytes;
      },
    };
    type Put = (key: string, data: Uint8Array) => Promise<unknown>;
    async function publish(put: Put) {
      if (!("version" in destination.pin) || destination.pin.version !== version)
        throw Error("invalid publication version");
      for (const path of publication.paths) await put(path, await publication.read(path));
      const pointer = encodePointer(publication);
      if (pointer.length > limits.maxFile) throw Error("current.json exceeds file size limit");
      await put(currentKey(destination.pin.contract), pointer);
    }
    return {
      count: first.count,
      bytes: first.bytes,
      ...(checkHost(destination.host).delivery === "versioned" && { publish, publication }),
      ...summary,
    };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
