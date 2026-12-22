import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Access } from "./access.js";
import { withSource, configuredOn, check as checkBuilt, type BuildConfig } from "./build.js";
import type { Config, IndexSetting } from "./config.js";
import { readGenerated, render, stageGenerated, textOptions } from "./generate.js";
import { resolveColumns } from "./infer.js";
import { table, type Column, type LogicalSchema } from "./logical.js";
import { allRows, exact, fullText, parquet, prefix, query } from "./parquet.js";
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

/** Tables stored whole, with the file that db.sql reads. */
function sqlTables(config: Config) {
  if (!config.sql) return;
  const files = Object.entries(config.indexes).flatMap(([name, group]) => {
    const search =
      Object.keys(group).find((id) => group[id].type === "query") ??
      Object.keys(group).find((id) => group[id].type === "all");
    return search ? [[name, name + "_" + search]] : [];
  });
  if (!files.length) throw Error("sql needs a table with query() or all()");
  return Object.fromEntries(files) as Record<string, string>;
}

async function loadSql(config: Config) {
  if (!config.sql) return;
  try {
    return (await import("./sql.js")).sql;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
    throw Error("sql: true needs a package. Run: npm install --save-exact squirreling@0.17.17");
  }
}

function validate(config: Config) {
  if (config.sql && Object.hasOwn(config.indexes, "sql"))
    throw Error("Rename the table sql, or remove sql: true. Both use db.sql");
  sqlTables(config);
  const files = new Map<string, string>();
  for (const [name, group] of Object.entries(config.indexes)) {
    if (!Object.keys(group).length) throw Error("Declare a search for " + name);
    for (const id of [name, ...Object.keys(group)])
      if (!word.test(id) || reserved.has(id))
        throw Error(`Rename ${JSON.stringify(id)} in indexes. Use ASCII letters, digits and _.`);
    for (const id of Object.keys(group)) {
      const file = name + "_" + id;
      const label = `indexes.${name}.${id}`;
      if (files.has(file))
        throw Error(`${files.get(file)} and ${label} use the same file name. Rename one of them.`);
      files.set(file, label);
    }
  }
  for (const name of Object.keys(config.select ?? {}))
    if (!Object.hasOwn(config.indexes, name)) throw Error("select names an unknown table " + name);
}

/** Row order within a file. Only the build uses it, so the generated code omits it. */
function ordered<I extends { tables(name: string): Record<string, Access> }>(
  index: I,
  order: readonly string[] | undefined,
): I {
  if (!order) return index;
  const tables = (name: string) =>
    Object.fromEntries(
      Object.entries(index.tables(name)).map(([key, access]) => [
        key,
        access.by === "key" && access.distinct ? access : { ...access, order },
      ]),
    );
  return { ...index, tables };
}

function indexOf(name: string, schema: LogicalSchema, id: string, setting: IndexSetting) {
  const columns = table(schema);
  const label = `indexes.${name}.${id}`;
  const column = (key: string, kinds: readonly string[]) => {
    if (!Object.hasOwn(schema, key))
      throw Error(`${label}: unknown column ${key}. Found: ${Object.keys(schema).join(", ")}`);
    if (!kinds.includes(schema[key].kind))
      throw Error(`${label}: ${key} is ${schema[key].kind}, expected ${kinds.join(" or ")}`);
    return columns[key];
  };
  type Text = Column<LogicalSchema> & { kind: "text" };
  type Key = Column<LogicalSchema> & { kind: "text" | "integer" | "bigint" };
  const keys = ["text", "integer", "bigint"];
  if (setting.type === "exact")
    return exact(column(setting.column, keys) as Key, { order: setting.order });
  if (setting.type === "prefix") {
    const index = prefix(column(setting.column, ["text"]) as Text);
    return ordered(index, setting.order);
  }
  if (setting.type === "all") return allRows(columns, { order: setting.order });
  if (setting.type === "query") return query(columns, { order: setting.order });
  if (setting.type === "fullText") {
    const { columns: refs } = textOptions(setting);
    const options = {
      ...(refs.document ? { document: column(refs.document, keys) as Key } : {}),
      ...(refs.filterBy ? { filterBy: column(refs.filterBy, ["text"]) as Text } : {}),
      normalize: setting.normalize,
    };
    const ref = column(setting.column, ["text"]) as Text;
    if (setting.match === undefined || setting.match === "contains")
      return ordered(fullText(ref, options), setting.order);
    if (setting.match !== "partial") throw Error(label + ": match must be contains or partial");
    const { maxTerms, unfilteredDfLimit } = setting;
    const terms = { match: "partial" as const, maxTerms, unfilteredDfLimit };
    return ordered(fullText(ref, { ...options, ...terms }), setting.order);
  }
  throw Error(label + ": unknown search " + JSON.stringify(setting));
}

function compile(
  config: Config,
  schemas: Record<string, LogicalSchema>,
  relations: Record<string, string>,
  version: string,
  sql?: Awaited<ReturnType<typeof loadSql>>,
) {
  const indexes = Object.fromEntries(
    Object.entries(config.indexes).map(([name, group]) => {
      const schema = schemas[name];
      if (!schema) throw Error(`Missing columns for ${name}. Run sdb build first.`);
      const declared = parquet(
        table(schema),
        Object.fromEntries(
          Object.entries(group).map(([id, setting]) => [id, indexOf(name, schema, id, setting)]),
        ),
        { namespace: name },
      );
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
    queries: sql && {
      sql: sql(
        Object.fromEntries(
          Object.entries(sqlTables(config)!).map(([name, file]) => [
            name,
            [file, table(schemas[name])] as const,
          ]),
        ),
      ),
    },
  } as Omit<BuildConfig<unknown>, "source">;
  // R2 readers follow the current version, so data updates need no redeploy.
  const client = { ...target, pin: host === "r2" ? { current: true } : { bundled: true } };
  return { compiled, client: client as Parameters<typeof render>[2] };
}

export async function buildProject(config: Config, { update = false } = {}) {
  validate(config);
  const sql = await loadSql(config);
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
      const { compiled, client } = compile(config, schemas, relations, input.version, sql);
      const staged = await stageGenerated(
        output,
        render(config.indexes, schemas, client, sqlTables(config)),
      );
      const result = await configuredOn(
        {
          ...ctx,
          relation: tables[names[0]].relation,
          input: { ...input, tables, unnamed: false },
        },
        { ...compiled, source: config.source, table: names[0] },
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
  validate(config);
  const schemas = await readGenerated(outputOf(config));
  if (!schemas) throw Error("Run sdb build first");
  const first = compile(config, schemas, {}, "unknown").compiled;
  const directory = resolve(first.outDir, prefixOf(first.destination));
  const manifest = await readFile(join(directory, first.destination.manifest), "utf8");
  const { compiled } = compile(
    config,
    schemas,
    {},
    JSON.parse(manifest).version,
    await loadSql(config),
  );
  await checkBuilt({ ...compiled, source: config.source });
}
