import { checkSettings } from "./settings.js";
import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { byEngine, type SearchIndex, type SearchQuery, type SeparateIndex } from "./engine.js";
import type { EngineBuild, Report } from "./release.js";
import { buildOn, checkOutput, withSource, type Build, type Context } from "./run.js";
import { separateBuilder } from "./separate-build.js";
import type { ProjectConfig as Config } from "./config.js";
import {
  importer,
  readGenerated,
  reference,
  render,
  stageGenerated,
} from "./generate.js";
import { resolveColumns } from "./infer.js";
import type { LogicalSchema } from "./logical.js";
import type { PluginOutput, PluginSettings, EnginePlugin, SearchSetting } from "./plugin.js";
import type { SourceTable } from "./source.js";
import { prefix as prefixOf, checkHost } from "./host.js";
import { manifestFormat, pointerFormat } from "./transport.js";

export const outputOf = (config: Pick<Config, "output">) => resolve(config.output ?? "./src/sdb.generated.ts");
/** Where the build writes. Versions wait outside the folder that is served until sdb deploy. */
function targetOf({ host, manifest = "manifest.json" }: Config) {
  const usual = host.delivery === "versioned" ? "./.sdb/build/data" : "./public/sdb";
  const directory = resolve(host.directory ?? usual);
  const path = basename(directory);
  if (!/^[\w-]+$/.test(path))
    throw Error(`Rename the folder ${JSON.stringify(path)} in host. Use ASCII letters, digits, _ and -`);
  return { outDir: dirname(directory), path, manifest };
}
const directoryOf = (config: Config) => {
  const { outDir, path } = targetOf(config);
  return join(outDir, path);
};
/** A build replaces the whole folder, so stop when it holds more than the previous index. */
async function checkTarget(config: Config) {
  const directory = directoryOf(config);
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  // macOS adds these by itself.
  const files = entries.filter((entry) => !entry.isDirectory() && entry.name !== ".DS_Store");
  // The settings may have named the manifest differently before.
  const manifests = files.filter(({ parentPath, name }) => parentPath === directory && name.endsWith(".json"));
  let written = 0;
  for (const { name } of manifests) {
    const found = await readFile(join(directory, name), "utf8")
      .then(JSON.parse)
      .catch(() => null);
    if ((found?.format || found?.sdb) && found.engines && found.files) written = found.files;
  }
  if (files.length > written)
    throw Error(
      `${directory} has ${files.length} files, but sdb wrote ${written || "none"} of them. The build replaces the whole folder, so set one for the index alone in host, or move the other files`,
    );
}
const word = /^[A-Za-z_][A-Za-z0-9_]*$/;
const reserved = new Set(["then", "assets", "constructor", "__proto__", "prototype"]);

/** Config files that name columns by string. Declarations in code hold functions instead. */
export function isProject(config: object): config is Config {
  const groups = Object.values((config as { indexes?: object }).indexes ?? {});
  return (
    groups.length > 0 &&
    groups.every(
      (group) =>
        !!group &&
        typeof group === "object" &&
        !Array.isArray(group) &&
        !Object.values(group).some((value) => typeof value === "function"),
    )
  );
}

const settings: Record<keyof Config, true> = {
  source: true,
  indexes: true,
  queries: true,
  select: true,
  output: true,
  host: true,
  manifest: true,
  limits: true,
  check: true,
};

async function validate(config: Config) {
  if ("schema" in config)
    throw Error('Set the schema in the source, such as fdl(url, { schema: "main" })');
  for (const key of Object.keys(config))
    if (!Object.hasOwn(settings, key))
      throw Error(`Unknown setting ${key}. Use one of: ${Object.keys(settings).join(", ")}`);
  checkSettings("limits", config.limits, ["maxReadBytes", "buildMemoryBytes"]);
  if (!config.source) throw Error('Set source, such as csv("./items.csv")');
  if (!config.host) throw Error("Set host, such as workersAssets()");
  checkHost(config.host);
  const usable = (id: string, place: string) => {
    if (!word.test(id) || reserved.has(id))
      throw Error(`Rename ${JSON.stringify(id)} in ${place}. Use ASCII letters, digits and _.`);
  };
  // Each name is a folder, and some file systems treat Search and search as one folder.
  const differ = (entries: [string, unknown][], place: string) => {
    const names = new Map<string, string>();
    for (const [id] of entries) {
      const other = names.get(id.toLowerCase());
      if (other) throw Error(`Rename ${id} or ${other} in ${place}. They differ only in case`);
      names.set(id.toLowerCase(), id);
    }
  };
  differ(Object.entries(config.indexes), "indexes");
  const declared = (setting: SearchSetting, label: string) => {
    if (typeof setting?.plugin?.compile !== "function")
      throw Error(
        `${label}: unknown search ${JSON.stringify(setting)}. Call a search function, such as exact("id")`,
      );
  };
  for (const [name, group] of Object.entries(config.indexes)) {
    const searches = Object.entries(group);
    if (!searches.length) throw Error("Declare a search for " + name);
    usable(name, "indexes");
    differ(searches, name);
    for (const [id, setting] of searches) {
      usable(id, "indexes");
      declared(setting, `indexes.${name}.${id}`);
    }
  }
  for (const [id, setting] of Object.entries(config.queries ?? {})) {
    usable(id, "queries");
    declared(setting, "queries." + id);
    if (Object.hasOwn(config.indexes, id))
      throw Error(`Rename ${id} in queries or indexes. Both would be db.${id}`);
  }
  for (const name of Object.keys(config.select ?? {}))
    if (!Object.hasOwn(config.indexes, name)) throw Error("select names an unknown table " + name);
  const plugins = new Map<EnginePlugin, PluginSettings>();
  const settingsOf = ({ plugin }: SearchSetting) => {
    const settings = plugins.get(plugin) ?? { tables: {}, queries: {} };
    plugins.set(plugin, settings);
    return settings;
  };
  for (const [name, group] of Object.entries(config.indexes))
    for (const [id, setting] of Object.entries(group))
      (settingsOf(setting).tables[name] ??= {})[id] = setting;
  for (const [id, setting] of Object.entries(config.queries ?? {}))
    settingsOf(setting).queries[id] = setting;
  for (const [plugin, settings] of plugins) await plugin.validate?.(settings);
  return plugins;
}

/** Code without the spaces and trailing commas that only format it. */
const compact = (code: string) =>
  code.replace(/("(?:[^"\\]|\\.)*")|\s+|,(?=\s*[)}\]])/g, (_, text = "") => text);

async function compile(
  config: Config,
  plugins: Map<EnginePlugin, PluginSettings>,
  schemas: Record<string, LogicalSchema>,
  version: string,
  outDir = targetOf(config).outDir,
) {
  const { use, lines } = importer();
  const outputs: PluginOutput[] = [];
  // One at a time, so that the same config always generates the same imports.
  for (const [plugin, { tables, queries }] of plugins)
    outputs.push(
      await plugin.compile({
        tables: Object.fromEntries(
          Object.entries(tables).map(([name, searches]) => {
            const schema = schemas[name];
            if (!schema) throw Error(`Missing columns for ${name}. Run sdb build first.`);
            return [name, { schema, searches }];
          }),
        ),
        queries,
        reference,
        use,
      }),
    );
  const engines = new Map<string, EngineBuild>();
  const indexes: Record<string, SearchIndex[]> = Object.create(null);
  const queries: Record<string, SearchQuery> = Object.create(null);
  for (const output of outputs) {
    const groups = [...byEngine(output.indexes, output.queries).values()];
    if (groups.length !== 1) throw Error("A plugin must declare its searches with one engine");
    const [{ engine }] = groups;
    if (engines.has(engine.name)) throw Error("Two plugins use the engine name " + engine.name);
    const builder =
      output.builder ?? separateBuilder(output.indexes as Record<string, SeparateIndex>);
    engines.set(engine.name, { engine, builder });
    for (const [name, index] of Object.entries(output.indexes)) (indexes[name] ??= []).push(index);
    Object.assign(queries, output.queries);
  }
  const { path, manifest } = targetOf(config);
  // The generated file is public, and the folder on this machine means nothing to the app.
  const { directory: _, ...host } = config.host;
  const { maxReadBytes } = config.limits ?? {};
  if (maxReadBytes !== undefined && !(Number.isSafeInteger(maxReadBytes) && maxReadBytes >= 1))
    throw Error("limits.maxReadBytes must be a positive integer");
  const place = { host, path, manifest, ...(maxReadBytes ? { limits: { maxReadBytes } } : {}) };
  const versioned = checkHost(host).delivery === "versioned";
  const rules: Record<string, number> = Object.assign({}, ...outputs.map((o) => o.rules));
  // What the files depend on. The rest of the generated file can change without a new contract.
  const agreed = {
    formats: [manifestFormat, pointerFormat],
    place: [path, manifest, host.range],
    columns: schemas,
    rules,
    imports: lines(),
    engines: [...engines.values()].map(({ engine: { name, format } }, i) => [name, format, outputs[i].code]),
  };
  const contract = createHash("sha256")
    .update(JSON.stringify(agreed, (_, value) => (typeof value === "string" ? compact(value) : value)))
    .digest("hex")
    .slice(0, 16);
  const build: Build<unknown> = {
    indexes,
    queries,
    engines: [...engines.values()],
    destination: { ...place, pin: versioned ? { version, contract } : { bundled: true } },
    outDir,
    check: config.check,
  };
  // Versioned readers follow the current version, so data updates need no redeploy.
  const pin = versioned ? { current: contract } : ({ bundled: true } as const);
  const state = { columns: schemas, rules, ...(versioned && { contract }) };
  const codes = outputs.map((o) => o.code);
  const code = render(schemas, { ...place, pin }, codes, lines(), state);
  return { build, code, state };
}

type Tables = {
  ctx: Context;
  schemas: Record<string, LogicalSchema>;
  /** Builds one config from the rows already read. */
  write(build: Build<unknown>, report: Report): ReturnType<typeof buildOn>;
};

/** Reads the source once, decides column types, and passes the typed rows on. */
function withTables<T>(
  config: Config,
  names: string[],
  previous: Record<string, LogicalSchema> | null | undefined,
  log: (line: string) => void,
  run: (tables: Tables) => Promise<T>,
) {
  const output = outputOf(config);
  return withSource(
    {
      source: config.source,
      table: names[0],
      outDir: directoryOf(config),
      memoryBytes: config.limits?.buildMemoryBytes,
    },
    async (ctx) => {
      const { db, input } = ctx;
      const schemas: Record<string, LogicalSchema> = Object.create(null);
      const relations: Record<string, string> = Object.create(null);
      const tables: Record<string, SourceTable> = Object.create(null);
      const changes: string[] = [];
      for (const name of names) {
        if (!Object.hasOwn(input.tables, name)) throw Error("Missing source table " + name);
        const source = input.tables[name];
        const relation = `"__sdb_rows_${name}"`;
        // Read remote rows once. Type checks and every search use this copy.
        // Only this read is parallel. Joins, groups and partitioned files change row order with threads.
        if (source.stored) await db.run("set threads = 4");
        try {
          await db.run(`create temp table ${relation} as select * from ${source.relation}`);
        } finally {
          await db.run("set threads = 1");
        }
        const resolved = await resolveColumns(
          db,
          name,
          { ...source, relation },
          previous?.[name],
          config.select?.[name],
        );
        for (const line of resolved.report) log(line);
        changes.push(...resolved.changes);
        schemas[name] = resolved.schema;
        relations[name] = "__sdb_typed_" + name;
        await db.run(`create temp view "${relations[name]}" as select * from ${resolved.relation}`);
        tables[name] = { ...source, relation: `"${relations[name]}"` };
      }
      if (changes.length)
        throw Error(
          [
            "The source no longer matches " + output + ":",
            ...changes.map((c) => "  " + c),
            "Fix the source, or run sdb build --update to accept the change. The previous index is unchanged.",
          ].join("\n"),
        );
      const typed = {
        ...ctx,
        relation: tables[names[0]].relation,
        input: { ...input, tables, unnamed: false },
      };
      return run({
        ctx,
        schemas,
        write: (build, report) => buildOn(typed, build, { relations, report }),
      });
    },
    names.slice(1),
  );
}

export async function buildProject(config: Config, options?: { update?: boolean }) {
  const { result, output } = await buildTarget(config, options);
  return { ...result, output };
}

/**
 * Also returns the declarations, to search the files after they are uploaded. With deploy, it stops
 * when apps with the current generated file could not read the new index.
 */
export async function buildTarget(config: Config, { update = false, deploy = false } = {}) {
  const plugins = await validate(config);
  await checkTarget(config);
  const output = outputOf(config);
  const generated = await readGenerated(output).catch((error) => {
    if (update && String(error.message).startsWith("Cannot read")) return null;
    throw error;
  });
  const previous = update ? null : generated;
  const accepted = previous?.rules ?? {};
  return withTables(
    config,
    Object.keys(config.indexes),
    previous?.columns,
    console.log,
    async ({ ctx, schemas, write }) => {
      const { build, code, state } = await compile(config, plugins, schemas, ctx.input.version);
      for (const [name, version] of Object.entries(state.rules))
        if (Object.hasOwn(accepted, name) && accepted[name] !== version)
          throw Error(
            `The search rules of ${name} changed from version ${accepted[name]} to ${version}, so answers can differ. Run sdb build --update to accept the change. The previous index is unchanged.`,
          );
      if (deploy && previous?.contract && previous.contract !== state.contract)
        throw Error(
          `Apps with the current ${output} cannot read the new index, because the searches or the version of static-db-builder changed. Run sdb build to write the file again, sdb deploy to upload the index, and then deploy your app with the file. Nothing was uploaded.`,
        );
      const staged = await stageGenerated(output, code);
      const result = await write(build, ({ fileBudget: { constrained, limit } }) => {
        const names = Object.keys(constrained);
        if (names.length)
          console.log(
            `warning: larger files for ${names.join(", ")} to stay within ${limit} files, so each search reads more`,
          );
      }).catch(async (error) => {
        await staged.discard();
        throw error;
      });
      await staged.commit();
      return { result, output, build };
    },
  );
}

type Variant = {
  name: string;
  indexes: Config["indexes"];
  /** Settings whose index files this one reads as they are. Used while their files are held. */
  filesOf?: Variant;
};
type Written = Awaited<ReturnType<typeof buildOn>>;

/**
 * Builds sets of searches from the same rows, one at a time, under a temporary directory.
 * Later sets can depend on what earlier ones measured. The published index and the generated file
 * stay as they are.
 */
export async function exploreProject<T extends object, R>(
  config: Config,
  first: readonly Variant[],
  root: string,
  measure: (build: Build<unknown>, output: Written) => Promise<T>,
  run: (
    attempt: (variant: Variant, hold?: boolean) => Promise<T | { error: string }>,
    release: (variant: Variant) => Promise<void>,
  ) => Promise<R>,
) {
  const prepare = async ({ name, indexes }: Variant) => {
    const variant: Config = { ...config, indexes, check: false };
    try {
      return { config: variant, plugins: await validate(variant) };
    } catch (error) {
      throw Error(`${name}: ${(error as Error).message}`);
    }
  };
  // Mistakes in the settings show before the source is read.
  const ready = new Map<Variant, Awaited<ReturnType<typeof prepare>>>();
  for (const variant of first) ready.set(variant, await prepare(variant));
  const names = Object.keys(config.indexes);
  const previous = await readGenerated(outputOf(config));
  let count = 0;
  return withTables(
    config,
    names,
    previous?.columns,
    () => {},
    async ({ ctx, schemas, write }) => {
      // Files kept after measuring, for settings that read the same files.
      const held = new Map<Variant, { outDir: string; output: Written }>();
      const release = async (variant: Variant) => {
        const files = held.get(variant);
        held.delete(variant);
        if (files && ![...held.values()].some(({ outDir }) => outDir === files.outDir))
          await rm(files.outDir, { recursive: true, force: true });
      };
      const result = await run(async (variant, hold = false) => {
        const files = variant.filesOf && held.get(variant.filesOf);
        const outDir = files?.outDir ?? join(root, String(count++));
        let built;
        try {
          const { config, plugins } = ready.get(variant) ?? (await prepare(variant));
          const { build } = await compile(config, plugins, schemas, ctx.input.version, outDir);
          built = { build, output: files?.output ?? (await write(build, () => {})) };
        } catch (error) {
          // Not fitting the limits of the host is a result too.
          if (!files) await rm(outDir, { recursive: true, force: true });
          return { error: (error as Error).message };
        }
        held.set(variant, { outDir, output: built.output });
        try {
          return await measure(built.build, built.output);
        } finally {
          if (!hold) await release(variant);
        }
      }, release);
      return { version: ctx.input.version, result };
    },
  );
}

/** Builds several sets of searches from the same rows. See exploreProject. */
export async function tryProject<T extends object>(
  config: Config,
  variants: readonly Variant[],
  root: string,
  measure: (build: Build<unknown>, output: Written) => Promise<T>,
) {
  const { version, result } = await exploreProject(config, variants, root, measure, async (attempt) => {
    const results: (T | { error: string })[] = [];
    for (const variant of variants) results.push(await attempt(variant));
    return results;
  });
  return { version, results: result };
}

/** The declarations that the current generated file was made from, without reading the source. */
export async function openProject(config: Config, version = "unknown") {
  const plugins = await validate(config);
  const schemas = (await readGenerated(outputOf(config)))?.columns;
  if (!schemas) throw Error("Run sdb build first");
  return (await compile(config, plugins, schemas, version)).build;
}

export async function checkProject(config: Config) {
  const first = await openProject(config);
  const directory = resolve(first.outDir, prefixOf(first.destination));
  const manifest = await readFile(join(directory, first.destination.manifest), "utf8");
  await checkOutput(await openProject(config, JSON.parse(manifest).sourceVersion));
}
