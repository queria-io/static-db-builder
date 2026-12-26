import { test } from "node:test";
import assert from "node:assert/strict";
import { DuckDBInstance } from "@duckdb/node-api";
import { compileQuery } from "../dist/plugins/engine/parquet/query.js";
import { bigint, boolean, date, integer, list, nullable, real, table, text } from "../dist/search.js";
import { schemaKey } from "../dist/core/logical.js";

const schema = table({
  id: integer(),
  title: nullable(text()),
  price: nullable(integer()),
  rate: nullable(real()),
  big: bigint(),
  day: nullable(date()),
  sold: nullable(boolean()),
  tags: nullable(list(text())),
})[schemaKey];

let seed = 7;
const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
const pick = (values) => values[random(values.length)];
// U+FF21 and an emoji sort differently by UTF-16 unit and by code point.
const titles = ["防水", "防水ケース", "スピーカー", "Ａ", "😀", "a", "B", "", "it's", "100%", null];
const days = ["2026-01-01", "2026-02-01", "1969-12-31"].map((d) => new Date(d));
const rows = Array.from({ length: 400 }, (_, id) => ({
  id,
  title: pick(titles),
  price: pick([null, -5, 0, 100, 100, 2500]),
  rate: pick([null, 0.1, 0.25, -3]),
  big: pick([1n, 9007199254740993n, 9007199254740992n]),
  day: pick([null, ...days]),
  sold: pick([null, true, false]),
  tags: pick([null, [], ["x"], ["x", "y"], ["y", "z", "x"], ["z"]]),
}));

const literal = (v) => {
  if (v === null) return "null";
  if (v instanceof Date) return `date '${v.toISOString().slice(0, 10)}'`;
  if (Array.isArray(v)) return `[${v.map(literal).join(",")}]::varchar[]`;
  return typeof v === "string" ? `'${v.replaceAll("'", "''")}'` : String(v);
};
const samples = {
  title: titles.slice(0, -1),
  price: [-5, 0, 100, 99],
  rate: [0.1, 0.25],
  big: [9007199254740992n, 9007199254740993n],
  day: days,
  sold: [true, false],
};
const signs = { lt: "<", lte: "<=", gt: ">", gte: ">=" };

function condition() {
  const [name, input, sql] = random(6) ? plainCondition() : listCondition();
  if (input === null || typeof input !== "object" || input instanceof Date || random(4))
    return [name, input, sql];
  return [name, { ...input, orNull: true }, `(${sql} or ${name} is null)`];
}
function listCondition() {
  const op = pick(["null", "notNull", "has", "hasSome", "hasEvery"]);
  if (op === "null") return ["tags", null, "tags is null"];
  if (op === "notNull") return ["tags", { not: null }, "tags is not null"];
  if (op === "has") {
    const value = pick(["x", "y", "w"]);
    return ["tags", { has: value }, `list_contains(tags, ${literal(value)})`];
  }
  const values = pick([[], ["x"], ["x", "y"], ["w", "z"]]);
  const call = op === "hasSome" ? "list_has_any" : "list_has_all";
  return ["tags", { [op]: values }, `${call}(tags, ${literal(values)})`];
}
function plainCondition() {
  const name = pick(Object.keys(samples));
  const value = pick(samples[name]);
  const ops = ["equal", "null", "not", "notNull", "in"];
  if (name !== "sold") ops.push(...Object.keys(signs));
  if (name === "title") ops.push("contains", "startsWith");
  const op = pick(ops);
  if (op === "equal") return [name, value, `${name} = ${literal(value)}`];
  if (op === "null") return [name, null, `${name} is null`];
  if (op === "not") return [name, { not: value }, `${name} <> ${literal(value)}`];
  if (op === "notNull") return [name, { not: null }, `${name} is not null`];
  if (op === "in") {
    const values = [value, pick(samples[name])];
    return [name, { in: values }, `${name} in (${values.map(literal).join(", ")})`];
  }
  if (op === "contains") return [name, { contains: value, normalize: [] }, `contains(title, ${literal(value)})`];
  if (op === "startsWith")
    return [name, { startsWith: value, normalize: [] }, `starts_with(title, ${literal(value)})`];
  return [name, { [op]: value }, `${name} ${signs[op]} ${literal(value)}`];
}
function where(depth = 1) {
  const parts = Array.from({ length: random(3) }, condition);
  // One condition per column, because a later key replaces an earlier one.
  const input = Object.fromEntries(parts.map(([name, value]) => [name, value]));
  const sql = Object.values(Object.fromEntries(parts.map(([name, , s]) => [name, s])));
  if (depth && random(2)) {
    const any = [where(0), where(0)];
    input.OR = any.map(([value]) => value);
    sql.push("(" + any.map(([, s]) => s).join(" or ") + ")");
  }
  return [input, sql.length ? "(" + sql.join(" and ") + ")" : "true"];
}

test("query returns the same rows in the same order as DuckDB", async () => {
  const db = await (await DuckDBInstance.create()).connect();
  await db.run(
    `create table t(id integer, title varchar, price integer, rate double, big bigint, day date, sold boolean, tags varchar[])`,
  );
  const names = ["id", ...Object.keys(samples)];
  const values = rows.map((r) => "(" + [...names, "tags"].map((n) => literal(r[n])).join(",") + ")");
  await db.run("insert into t values " + values.join(","));
  let nonempty = 0;
  for (let i = 0; i < 1000; i++) {
    const [input, sql] = where();
    const keys = [...new Set([pick(names), pick(names)])];
    const orderBy = keys.map((name) => ({ [name]: pick(["asc", "desc"]) }));
    const limit = pick([undefined, 0, 1, 20]);
    const offset = pick([undefined, 0, 7]);
    const request = { where: input, orderBy, limit, offset, select: ["id"] };
    const order = orderBy.map((o) => Object.entries(o)[0].join(" ") + " nulls last");
    const statement =
      `select id from t where ${sql} order by ${[...order, "id"].join(", ")}` +
      (limit === undefined ? "" : " limit " + limit) +
      (offset ? " offset " + offset : "");
    const expected = (await db.runAndReadAll(statement)).getRowObjects();
    const actual = compileQuery(schema, request)(rows);
    assert.deepEqual(
      actual,
      expected.map((r) => ({ id: r.id })),
      statement,
    );
    if (actual.length) nonempty++;
  }
  assert.ok(nonempty > 300, "only " + nonempty + " queries returned rows");
  db.closeSync();
});

test("query returns copies and keeps the stored order without orderBy", () => {
  const run = compileQuery(schema, { where: { price: 100 }, limit: 2 });
  const first = run(rows);
  assert.deepEqual(first, rows.filter((r) => r.price === 100).slice(0, 2));
  first[0].price = 1;
  assert.equal(run(rows)[0].price, 100);
});

test("query rejects requests that would otherwise return wrong rows", () => {
  for (const [request, message] of [
    [{ where: { price: undefined } }, /where\.price is undefined/],
    [{ where: { cost: 1 } }, /unknown column cost/],
    [{ where: { price: "100" } }, /where\.price must be integer/],
    [{ where: { price: {} } }, /no condition/],
    [{ where: { price: { like: 1 } } }, /unknown condition where\.price\.like/],
    [{ where: { price: { contains: "1" } } }, /unknown condition/],
    [{ where: { title: { normalize: ["nfkc"] } } }, /normalize needs contains or startsWith/],
    [{ where: { title: { contains: "x", normalize: true } } }, /normalize must be an array/],
    [{ where: { price: { gt: 1, normalize: ["nfkc"] } } }, /unknown condition/],
    [{ where: { price: { lt: null } } }, /where\.price\.lt must be integer/],
    [{ where: { tags: "x" } }, /list/],
    [{ where: { tags: ["x"] } }, /list/],
    [{ where: { tags: { has: 1 } } }, /where\.tags\.has must be text/],
    [{ where: { tags: { has: undefined } } }, /where\.tags\.has must be text/],
    [{ where: { tags: { hasSome: "x" } } }, /must be an array/],
    [{ where: { tags: { contains: "x" } } }, /unknown condition where\.tags\.contains/],
    [{ where: { tags: {} } }, /no condition/],
    [{ where: { price: { orNull: true } } }, /no condition/],
    [{ where: { price: { gt: 1, orNull: false } } }, /orNull must be true/],
    [{ orderBy: { tags: "asc" } }, /list and cannot be sorted/],
    [{ orderBy: { price: "up" } }, /asc or desc/],
    [{ select: ["cost"] }, /unknown column cost/],
    [{ limit: -1 }, /limit/],
    [{ take: 1 }, /unknown search option take/],
  ])
    assert.throws(() => compileQuery(schema, request), message);
});
