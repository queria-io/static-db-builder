import { identifier } from "../../../core/names.js";
import { describe } from "../../../core/source-schema.js";
import type { SourcePlugin, SourceTable } from "../../../core/source.js";

const schema = "sdb_views";
// DuckDB looks up a name without a schema in the schema of the view first. The tables of the source
// get names that no table can have, in a schema of their own, so that no view reads itself.
const inputOf = (name: string) => `sdb_view_inputs."input ${identifier(name)}"`;
const quote = (text: string) => "'" + text.replaceAll("'", "''") + "'";

/** The tables that a query reads, without the names it defines itself in WITH. */
function tablesOf(view: string, tree: unknown): string[] {
  const tables = new Set<string>();
  const own = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const { type, table_name, schema_name, cte_map } = node as Record<string, unknown>;
    if (type === "BASE_TABLE") {
      if (schema_name)
        throw Error(
          `View ${view} reads ${schema_name}.${table_name}. Write only the table name, and set the schema in the source, as in fdl(url, { schema })`,
        );
      tables.add(String(table_name));
    }
    for (const { key } of (cte_map as { map?: { key: string }[] } | undefined)?.map ?? [])
      own.add(key);
    Object.values(node).forEach(visit);
  };
  visit(tree);
  return [...tables].filter((name) => !own.has(name));
}

/**
 * Adds tables made with SQL from the tables of another source. A view may have the name of a table
 * it reads, and then replaces it. Tables without a view stay as they are.
 */
export function views(source: SourcePlugin, queries: Readonly<Record<string, string>>): SourcePlugin {
  for (const name of Object.keys(queries)) identifier(name);
  return {
    async snapshot(context) {
      const { db, table, requested } = context;
      const wanted = [...new Set([...(table ? [table] : []), ...requested])];
      const used = wanted.filter((name) => Object.hasOwn(queries, name));
      const reads = new Map<string, string[]>();
      for (const name of used) {
        const parsed = await db.runAndReadAll(`select json_serialize_sql(${quote(queries[name])})`);
        const tree = JSON.parse(String(parsed.value(0, 0)));
        if (tree.error) throw Error(`View ${name}: ${tree.error_message}`);
        if (tree.statements.length !== 1) throw Error(`View ${name} must be one SELECT`);
        reads.set(name, tablesOf(name, tree));
      }
      const inputs = [
        ...new Set([
          ...wanted.filter((name) => !Object.hasOwn(queries, name)),
          ...[...reads.values()].flat(),
        ]),
      ];
      const input = await source.snapshot({
        ...context,
        table: table && !Object.hasOwn(queries, table) ? table : inputs[0],
        requested: inputs,
      });
      const tables: Record<string, SourceTable> = Object.assign(Object.create(null), input.tables);
      for (const name of [schema, "sdb_view_inputs"]) await db.run(`create schema if not exists ${name}`);
      for (const name of new Set([...reads.values()].flat()))
        if (Object.hasOwn(input.tables, name))
          await db.run(
            `create or replace view ${inputOf(name)} as select * from ${input.tables[name].relation}`,
          );
      for (const [name, names] of reads) {
        const missing = names.filter((n) => !Object.hasOwn(input.tables, n));
        if (missing.length)
          throw Error(`View ${name} reads tables that the source does not have: ${missing.join(", ")}`);
        const inner = names
          .map((n) => `"${n}" as (select * from ${inputOf(n)})`)
          .join(", ");
        const relation = `${schema}."${name}"`;
        await db.run(
          `create or replace view ${relation} as ${inner && `with ${inner} `}select * from (${queries[name].replace(/;\s*$/, "")}\n)`,
        );
        tables[name] = { relation, schema: await describe(db, relation) };
      }
      return { ...input, primary: table ?? input.primary, tables, unnamed: false };
    },
  };
}
