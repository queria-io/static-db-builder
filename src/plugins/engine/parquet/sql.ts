import { invalid } from "../../../core/errors.js";
import { engine } from "./engine.js";
import { copyRow } from "../../../core/copy.js";
import { collect, executeSql, extractTables, parseSql } from "squirreling";
import type { open, Read } from "./planner/reader.js";
import { schemaKey, type LogicalSchema, type Table } from "../../../core/logical.js";

type Scalar = string | number | bigint | boolean | Date | null;
export type SqlValue = Scalar | readonly Scalar[];
type Node = Record<string, unknown>;

const token = (i: number) => `\u0000sdb:${i}\u0000`;
const tokenPattern = /^\u0000sdb:(\d+)\u0000$/;
const isNode = (value: unknown): value is Node =>
  !!value && typeof value === "object" && !(value instanceof Date);

/** Errors of the SQL text come from the library, without a code. */
const inSql = (error: unknown) => invalid(error instanceof Error ? error.message : String(error));
function parse(query: string) {
  try {
    return parseSql({ query });
  } catch (error) {
    throw inSql(error);
  }
}

/** Parse the text, then put the values into the syntax tree. They never become SQL text. */
function statement(strings: readonly string[], values: readonly SqlValue[]) {
  const bound = new Set<number>();
  let text = strings[0];
  values.forEach((value, i) => {
    if (value === undefined) throw invalid(`SQL value ${i + 1} is undefined`);
    // The grammar takes only a number here, so there is no node to hold the value.
    if (/\b(limit|offset)\s+$/i.test(strings[i])) {
      if (!Number.isSafeInteger(value) || (value as number) < 0)
        throw invalid("limit and offset must be 0 or more");
      text += value;
      bound.add(i);
    } else text += `'${token(i)}'`;
    text += strings[i + 1];
  });
  const parsed = parse(text);

  const parameter = (node: unknown) => {
    const match =
      isNode(node) && node.type === "literal" && typeof node.value === "string"
        ? tokenPattern.exec(node.value)
        : null;
    return match && Number(match[1]);
  };
  // Values taken from an array are final. One that looks like a token must stay a value.
  const placed = new Set<Node>();
  const visit = (node: Node) => {
    if (placed.has(node)) return;
    if (node.type === "in valuelist") {
      node.values = (node.values as Node[]).flatMap((item) => {
        const i = parameter(item);
        const value = i === null ? undefined : values[i];
        if (i === null || !Array.isArray(value)) return [item];
        bound.add(i);
        return value.map((v: Scalar) => {
          if (v === undefined) throw invalid(`SQL value ${i + 1} contains undefined`);
          const literal = { ...item, value: v };
          placed.add(literal);
          return literal;
        });
      });
    }
    for (const key of ["orderBy", "groupBy", "partitionBy"])
      for (const item of (node[key] as Node[] | undefined) ?? []) {
        // A value here would sort or group by a constant, not by the column it names.
        if (parameter(key === "orderBy" ? item.expr : item) !== null)
          throw invalid("A value cannot name a column. Write the column in the SQL text");
        // Empty values come last in both directions, as in query() and DuckDB.
        if (key === "orderBy") item.nulls ??= "LAST";
      }
    const i = parameter(node);
    if (i !== null) {
      if (Array.isArray(values[i])) throw invalid("Use an array only as: column in (${values})");
      node.value = values[i];
      bound.add(i);
      return;
    }
    if (
      node.type === "literal" &&
      Number.isInteger(node.value) &&
      !Number.isSafeInteger(node.value)
    )
      throw invalid("Integer is too large for SQL text. Pass it as a bigint value: ${123n}");
    for (const child of Object.values(node))
      for (const item of Array.isArray(child) ? child : [child]) if (isNode(item)) visit(item);
  };
  visit(parsed as unknown as Node);
  if (bound.size !== values.length) throw invalid("A value is used where SQL does not accept one");
  return parsed;
}

/** SQL over tables stored whole. Each entry is the stored file name and its columns. */
export function sql(tables: Record<string, readonly [string, Table<LogicalSchema>]>) {
  return {
    engine,
    client:
      (db: ReturnType<typeof open>, read: Read) =>
      async <T = Record<string, unknown>>(
        strings: TemplateStringsArray,
        ...values: SqlValue[]
      ): Promise<T[]> => {
        if (!Array.isArray(strings) || !Object.hasOwn(strings, "raw"))
          throw invalid("Write db.sql`...` without parentheses, so that values stay separate");
        const query = statement(strings, values);
        const names = extractTables(query);
        for (const name of names)
          if (!Object.hasOwn(tables, name))
            throw invalid(
              `unknown table ${name}. Tables with query() or all(): ${Object.keys(tables).join(", ")}`,
            );
        const loaded = await Promise.all(
          names.map(async (name) => {
            const [file, table] = tables[name];
            const rows = await db.all<Record<string, unknown>>(read, file);
            // Column names of an empty table cannot come from its rows.
            const empty = {
              columns: Object.keys(table[schemaKey]),
              numRows: 0,
              scan: () => ({
                rows: async function* () {},
                appliedWhere: false,
                appliedLimitOffset: false,
              }),
            };
            return [name, rows.length ? rows : empty];
          }),
        );
        // Every table is in memory by now, so an error is about the query.
        const run = async () => collect(executeSql({ tables: Object.fromEntries(loaded), query }));
        const result = await run().catch((error) => {
          throw inSql(error);
        });
        return result.map(copyRow) as T[];
      },
  };
}
