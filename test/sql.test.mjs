import { test } from "node:test";
import assert from "node:assert/strict";
import { DuckDBInstance } from "@duckdb/node-api";
import { bigint, boolean, date, integer, nullable, real, table, text } from "../dist/search.js";
import { sql } from "../dist/plugins/engine/parquet/sql.js";

const items = table({
  id: integer(),
  title: nullable(text()),
  category: text(),
  price: nullable(integer()),
  rate: nullable(real()),
  big: bigint(),
  day: date(),
  sold: boolean(),
});
const shops = table({ id: integer(), category: nullable(text()), name: text() });
const none = table({ id: integer(), name: text() });

// Squirreling sorts text by UTF-16 unit, so an emoji comes before U+E000..U+FFFF such as
// full-width Latin letters. DuckDB and query() sort by code point. README notes this.
let seed = 11;
const pick = (values) => values[(seed = (seed * 48271) % 2147483647) % values.length];
const rows = Array.from({ length: 300 }, (_, id) => ({
  id,
  title: pick(["防水ケース", "スピーカー", "it's", "100%", "😀", "a", "B", null]),
  category: pick(["音響", "小物", "家具"]),
  price: pick([null, 0, 100, 250, 5000]),
  rate: pick([null, 0.5, 1.25, -3]),
  big: pick([1n, 9007199254740992n, 9007199254740993n]),
  day: pick(["2026-01-02", "2026-01-31", "2025-12-31"].map((d) => new Date(d))),
  sold: pick([true, false]),
}));
const stores = [
  { id: 1, category: "音響", name: "東" },
  { id: 2, category: "音響", name: "西" },
  { id: 3, category: null, name: "南" },
  { id: 4, category: "食品", name: "北" },
];
const data = { items_query: rows, shops_all: stores, none_all: [] };
const db = { all: async (_read, name) => data[name] };
const run = sql({
  items: ["items_query", items],
  shops: ["shops_all", shops],
  none: ["none_all", none],
}).client(db, null);

const literal = (v) => {
  if (Array.isArray(v)) return v.map(literal).join(", ");
  if (v === null) return "null";
  if (v instanceof Date) return `date '${v.toISOString().slice(0, 10)}'`;
  return typeof v === "string" ? `'${v.replaceAll("'", "''")}'` : String(v);
};
// Counts are bigint in DuckDB and number here. Compare them by value.
const plain = (value) =>
  JSON.parse(
    JSON.stringify(value, (_, v) =>
      typeof v === "bigint" ? (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)) : v,
    ),
  );

test("db.sql returns the same rows as DuckDB", async (t) => {
  const duck = await (await DuckDBInstance.create()).connect();
  t.after(() => duck.closeSync());
  await duck.run(`create table items(id integer, title varchar, category varchar, price integer,
    rate double, big bigint, day date, sold boolean);
    create table shops(id integer, category varchar, name varchar);
    create table none(id integer, name varchar)`);
  for (const [name, list] of [
    ["items", rows],
    ["shops", stores],
  ])
    await duck.run(
      `insert into ${name} values ` +
        list.map((r) => "(" + Object.values(r).map(literal).join(",") + ")").join(","),
    );
  const same = async (strings, ...values) => {
    const query = String.raw({ raw: strings }, ...values.map(literal));
    const expected = (await duck.runAndReadAll(query)).getRowObjectsJS();
    assert.ok(expected.length, "no rows: " + query);
    assert.deepEqual(plain(await run(strings, ...values)), plain(expected), query);
  };
  const [category, max, quoted] = ["音響", 5000, "it's"];
  await same`select id, title from items where category = ${category} and price < ${max} order by price, id limit 20`;
  await same`select category, count(*) as n, sum(price) as total, avg(price) as mean, min(price) as low, max(day) as last from items group by category order by category`;
  await same`select category, count(price) as n, count(distinct title) as titles from items group by category having count(*) > ${10} order by n desc, category`;
  await same`select id from items where title = ${quoted} order by id`;
  await same`select id from items where title in (${["it's", "スピーカー"]}) order by id desc limit ${7} offset ${3}`;
  // An array value that looks like the internal mark of another value stays a string.
  assert.deepEqual(
    await run`select id from items where category in (${["\u0000sdb:1\u0000"]}) and ${category} = '音響'`,
    [],
  );
  await same`select id, price from items order by price, id`;
  await same`select id, price from items order by price desc, id`;
  await same`select id, title from items order by title, id`;
  await same`select id, title from items order by title desc, id`;
  await same`select id from items where big = ${9007199254740993n} order by id`;
  await same`select id from items where day >= ${new Date("2026-01-01")} and sold order by id`;
  await same`select id from items where price <> ${100} order by id`;
  await same`select id from items where price is null or rate < ${0} order by id`;
  await same`select id from items where title like ${"%ケース"} order by id`;
  await same`select i.id, s.name from items i join shops s on i.category = s.category where i.price > ${100} order by i.id, s.id`;
  await same`select s.name, count(i.id) as n from shops s left join items i on i.category = s.category group by s.name, s.id order by s.id`;
  await same`with cheap as (select * from items where price < ${300}) select category, count(*) as n from cheap group by category order by n, category`;
  await same`select id from items where category in (select category from shops) order by id`;
  await same`select category, case when price > ${200} then ${"high"} else ${"low"} end as band, count(*) as n from items group by 1, 2 order by 1, 2`;
  await same`select date_trunc('month', day) as month, count(*) as n from items group by 1 order by 1`;
  await same`select * from (select id, category, row_number() over (partition by category order by price desc, id) as k from items) t where k <= ${2} order by category, k`;
  await same`select distinct category, sold from items order by category, sold`;
  await same`select count(*) as n from none`;
  await same`select s.id, n.name from shops s left join none n on n.id = s.id order by s.id`;
  await same`select id from items where category = 'a' union all select id from shops order by id`;
});

test("db.sql keeps values out of the SQL text and rejects misleading uses", async () => {
  assert.deepEqual(await run`select id from items where title = ${"' or 1=1 --"}`, []);
  assert.deepEqual(await run`select id, name from none`, []);
  const column = "price";
  await assert.rejects(run`select id from items order by ${column}`, /cannot name a column/);
  await assert.rejects(run`select count(*) from items group by ${column}`, /cannot name a column/);
  await assert.rejects(run`select id from items where id = ${undefined}`, /undefined/);
  await assert.rejects(run`select id from items where id = ${[1, 2]}`, /array only/);
  await assert.rejects(run`select id from items limit ${-1}`, /limit and offset/);
  await assert.rejects(run`select id from items where big = 9007199254740993`, /too large/);
  await assert.rejects(run`select id from other`, /unknown table other.*items, shops, none/);
  await assert.rejects(run`delete from items`, /SELECT/);
  await assert.rejects(run`delete from items`, { code: "SDB_INVALID_ARGUMENT" });
  await assert.rejects(run`select no_such(id) from items`, { code: "SDB_INVALID_ARGUMENT" });
  await assert.rejects(run("select 1"), /without parentheses/);
});
