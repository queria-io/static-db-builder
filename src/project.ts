import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withSource, configuredOn, checkOutput, type BuildConfig } from "./run.js";
import { noTables } from "./storage.js";
import type { Config } from "./config.js";
import { readGenerated, reference, render, stageGenerated } from "./generate.js";
import { resolveColumns } from "./infer.js";
import type { LogicalSchema } from "./logical.js";
import type { PluginOutput, PluginSettings, SearchPlugin, SearchSetting } from "./plugin.js";
import type { SourceTable } from "./sources/source.js";
import { prefix as prefixOf, type Target } from "./target.js";

const outputOf = (config: Config) => resolve(config.output ?? "./src/sdb.generated.ts");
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
        !Object.values(group).some((value) => typeof value === "function"),
    )
  );
}

async function validate(config: Config) {
  const usable = (id: string, place: string) => {
    if (!word.test(id) || reserved.has(id))
      throw Error(`Rename ${JSON.stringify(id)} in ${place}. Use ASCII letters, digits and _.`);
  };
  const declared = (setting: SearchSetting, label: string) => {
    if (typeof setting?.plugin?.compile !== "function")
      throw Error(label + ": unknown search " + JSON.stringify(setting));
  };
  for (const [name, group] of Object.entries(config.indexes)) {
    const searches = Object.entries(group);
    if (!searches.length) throw Error("Declare a search for " + name);
    usable(name, "indexes");
    for (const [id, setting] of searches) {
      usable(id, "indexes");
      declared(setting, `indexes.${name}.${id}`);
      if (setting.plugin !== searches[0][1].plugin)
        throw Error(`indexes.${name}: use searches from one plugin`);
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
  const plugins = new Map<SearchPlugin, PluginSettings>();
  const settingsOf = ({ plugin }: SearchSetting) => {
    const settings = plugins.get(plugin) ?? { tables: {}, queries: {} };
    plugins.set(plugin, settings);
    return settings;
  };
  for (const [name, group] of Object.entries(config.indexes))
    settingsOf(Object.values(group)[0]).tables[name] = group;
  for (const [id, setting] of Object.entries(config.queries ?? {}))
    settingsOf(setting).queries[id] = setting;
  for (const [plugin, settings] of plugins) await plugin.validate?.(settings);
  return plugins;
}

async function compile(
  config: Config,
  plugins: Map<SearchPlugin, PluginSettings>,
  schemas: Record<string, LogicalSchema>,
  relations: Record<string, string>,
  version: string,
) {
  const outputs = await Promise.all(
    [...plugins].map(([plugin, { tables, queries }]) =>
      plugin.compile({
        tables: Object.fromEntries(
          Object.entries(tables).map(([name, searches]) => {
            const schema = schemas[name];
            if (!schema) throw Error(`Missing columns for ${name}. Run sdb build first.`);
            return [name, { schema, searches }];
          }),
        ),
        queries,
        reference,
      }),
    ),
  );
  const compiledIndexes = Object.assign({}, ...outputs.map((o) => o.indexes));
  const indexes = Object.fromEntries(
    Object.keys(config.indexes).map((name) => {
      const declared: PluginOutput["indexes"][string] = compiledIndexes[name];
      if (!("prepare" in declared)) return [name, declared];
      // Each table feeds its own searches.
      const prepare: typeof declared.prepare = (key, ctx) =>
        declared.prepare(key, { ...ctx, rows: relations[name], primaryTable: undefined });
      return [name, { ...declared, prepare }];
    }),
  );
  const {
    host = "workers-assets",
    path = "data",
    manifest = "manifest.json",
  } = config.target ?? {};
  const target = { host, path, manifest };
  const destination = {
    ...target,
    pin: host === "r2" ? { version } : { bundled: true },
  } as Target;
  const compiled = {
    indexes,
    destination,
    outDir: config.outDir ?? "./public",
    tables: config.tables,
    check: config.check,
    queries: Object.assign({}, ...outputs.map((o) => o.queries)),
  } as Omit<BuildConfig<unknown>, "source">;
  // R2 readers follow the current version, so data updates need no redeploy.
  const client = { ...target, pin: host === "r2" ? { current: true } : { bundled: true } };
  const code = render(
    schemas,
    client as Parameters<typeof render>[1],
    outputs.map((o) => o.code),
  );
  const stores = outputs.flatMap((o) => (o.storage ? [o.storage] : []));
  if (stores.length > 1) throw Error("Use one plugin that stores tables");
  return { compiled, code, storage: stores[0] ?? noTables };
}

export async function buildProject(config: Config, { update = false } = {}) {
  const plugins = await validate(config);
  const output = outputOf(config);
  const generated = await readGenerated(output).catch((error) => {
    if (update && String(error.message).startsWith("Cannot read")) return null;
    throw error;
  });
  const previous = update ? null : generated;
  const names = Object.keys(config.indexes);
  return withSource(
    {
      source: config.source,
      schema: config.schema,
      table: names[0],
      outDir: config.outDir ?? "./public",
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
        await db.run(`create temp table ${relation} as select * from ${source.relation}`);
        const resolved = await resolveColumns(
          db,
          name,
          { ...source, relation },
          previous?.[name],
          config.select?.[name],
        );
        for (const line of resolved.report) console.log(line);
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
      const { compiled, code, storage } = await compile(
        config,
        plugins,
        schemas,
        relations,
        input.version,
      );
      const staged = await stageGenerated(output, code);
      const result = await configuredOn(
        {
          ...ctx,
          relation: tables[names[0]].relation,
          input: { ...input, tables, unnamed: false },
        },
        { ...compiled, source: config.source, table: names[0] },
        storage,
        relations,
        ({ fileBudget: { constrained, limit } }) => {
          const names = Object.keys(constrained);
          if (names.length)
            console.log(
              `warning: larger files for ${names.join(", ")} to stay within ${limit} files, so each search reads more`,
            );
        },
      ).catch(async (error) => {
        await staged.discard();
        throw error;
      });
      await staged.commit();
      return { ...result, output };
    },
    names.slice(1),
  );
}

export async function checkProject(config: Config) {
  const plugins = await validate(config);
  const schemas = await readGenerated(outputOf(config));
  if (!schemas) throw Error("Run sdb build first");
  const first = (await compile(config, plugins, schemas, {}, "unknown")).compiled;
  const directory = resolve(first.outDir, prefixOf(first.destination));
  const manifest = await readFile(join(directory, first.destination.manifest), "utf8");
  const { compiled, storage } = await compile(
    config,
    plugins,
    schemas,
    {},
    JSON.parse(manifest).version,
  );
  await checkOutput({ ...compiled, source: config.source }, storage);
}
