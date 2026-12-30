import { workersAssets } from "static-db-builder/host/workers-assets";
import { contains, containsSelect, exact } from "static-db-builder/engine/parquet/client";
import { type Destination } from "static-db-builder/engine/parquet/internals";
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals";
type Item = { id: string; label: string; zone: string };
type Query = { value: string };
const match = {
  key: (q: Query) => q.value,
  accept: (_q: Query, _row: Item) => true,
  order: ["id"],
};
const indexes = {
  byName: exact("label", match),
};
const destination: Destination = {
  host: workersAssets(),
  path: "data",
  manifest: "index.json",
  pin: { bundled: true },
};
const db = await createClient(
  { indexes, destination, auxiliary: { cities: { kind: "plain", order: [] } } },
  { files: async () => null },
);
const q = { value: "abc" };
const a: Item[] = await db.byName(q);
const c: Item[] = await db.cities.all<Item>();
// @ts-expect-error wrong query
await db.byName(42);
// @ts-expect-error unknown index
await db.notDeclared(q);
// @ts-expect-error unknown result property
a[0].missing;

// @ts-expect-error The Parquet reader owns the decoder.
await createClient({ indexes, destination }, { files: async () => null, compressors: {} });
import { prefix } from "static-db-builder/engine/parquet/client";
import { all } from "static-db-builder/engine/parquet/internals";
const completion = prefix<Item>("items", "label", { order: ["id"] });
const lists = await createClient(
  { indexes: { completion }, destination, auxiliary: { tags: all("label") } },
  { files: async () => null },
);
const suggestions: Item[] = await lists.completion("x");
// @ts-expect-error prefixes are strings
await lists.completion(42);
// @ts-expect-error key column must exist
prefix<Item>("items", "missing", { order: ["id"] });

import { table, integer, text, date, timestamp, bigint, real, boolean, list, nullable, type InferRow } from "static-db-builder";
const articles = table({
  id: integer(),
  title: text(),
  zone: nullable(text()),
  bytes: bigint(),
  created: timestamp(),
  published: date(),
  featured: boolean(),
  weight: real(),
  tags: nullable(list(nullable(text()))),
});
const typed = await createClient(
  {
    indexes: {
      suggest: prefix(articles.title, { order: [articles.id] }),
      find: exact(articles.id),
      search: contains(articles.title, { document: articles.id, filterBy: articles.zone }),
    },
    auxiliary: { articles: all(articles) },
    destination,
  },
  { files: async () => null },
);
const article: InferRow<typeof articles> = (await typed.suggest("ab"))[0];
const words: (string | null)[] | null = article.tags;
const city: string | null = (await typed.find(1))[0].zone;
const published: Date = (await typed.articles.all())[0].published;
const size: bigint = (await typed.search("ab", { where: { zone: "Z" } }))[0].bytes;
await typed.search("ab", { where: { zone: "Z" }, limit: 10 });
const signal = new AbortController().signal;
await typed.search.preload("ab", { signal });
await typed.search("ab", { signal, limit: 2 });
const firstPage = await typed.search.page("ab", { limit: 10, where: { zone: "Z" } });
const pagedBytes: bigint = firstPage.rows[0].bytes;
await typed.search.page("ab", { limit: 10, where: { zone: "Z" }, cursor: firstPage.nextCursor, signal });
// @ts-expect-error a page must have a limit
await typed.search.page("ab", {});
// @ts-expect-error only the configured filter can be used
await typed.search.page("ab", { limit: 10, where: { id: 1 } });
await typed.suggest("ab", { limit: 10 });
// @ts-expect-error a numeric key cannot be looked up as a string
await typed.find("1");
// @ts-expect-error a nullable string may not be present
const required: string = article.zone;
// @ts-expect-error rows never include plugin columns
(await typed.search("ab"))[0].g;
// @ts-expect-error the filter must reference the declared column
await typed.search("ab", { where: { title: "a" } });
// @ts-expect-error all is tied to its table
(await typed.articles.all())[0].missing;
// @ts-expect-error prefix requires a text column
prefix(articles.id);
// @ts-expect-error a list cannot be used as an exact key
exact(articles.tags);
// @ts-expect-error unknown columns cannot set the order
prefix(articles.title, { order: [articles.missing] });

import { build } from "static-db-builder/engine/parquet/internals";
await build({
  indexes: {
    suggest: prefix(articles.title),
    byId: exact(articles.id),
    search: contains(articles.title, { document: articles.id, filterBy: articles.zone }),
  },
  auxiliary: { articles: all(articles, { order: [articles.id] }) },
  destination,
  source: { files: ["articles.parquet"], version: "1" },
  outDir: "dist",
});

const byId = await createClient({ destination, indexes: { byId: exact(articles.id) } }, { files: async () => null });
const ids = await createClient(
  { destination, indexes: { ids: containsSelect(articles.title, [articles.id]) } },
  { files: async () => null },
);
const chosen: { id: number } = (await ids.ids("ab", { limit: 1, signal }))[0];
void chosen;
// @ts-expect-error the text is not in the index
void (await ids.ids("ab"))[0].title;
const places = await createClient(
  { destination, indexes: { ids: containsSelect(articles.title, [articles.id], { position: "at" }) } },
  { files: async () => null },
);
const placed: { id: number; at: number } = (await places.ids("ab"))[0];
void placed;
const several: { id: number; title: string }[] = await byId.byId.many([1, 2]);
// @ts-expect-error the values have the type of the column
byId.byId.many(["1"]);

// @ts-expect-error the raw lookup key is for composition only
db.byName(q, "override");

const custom = await createClient(
  {
    destination,
    indexes: {
      counts: {
        tables: () => ({}),
        bind: () => async (word: string, limit: number) => word.slice(0, limit),
      },
    },
  },
  { files: async () => null },
);
const truncated: string = await custom.counts("alpha", 3);
// @ts-expect-error the plugin's second argument is required
custom.counts("alpha");

import "./engines.mjs";

// query: columns, value types and the returned columns come from the declaration.
import { parquet as grouped, query as conditions } from "static-db-builder/engine/parquet/client";
import { integer as int, table as declare, text as str, nullable as opt, list as many } from "static-db-builder";
const products = declare({ id: int(), title: opt(str()), tags: many(str()) });
const shop = await createClient(
  {
    indexes: { products: grouped(products, { query: conditions(products) }) },
    destination: { host: workersAssets(), path: "d", manifest: "m.json", pin: { bundled: true } },
  },
  { files: async () => null },
);
const picked = await shop.products.query({
  where: { id: { gte: 1 }, OR: [{ title: null }, { title: { contains: "a" } }] },
  orderBy: [{ title: "asc" }, { id: "desc" }],
  select: ["title"],
});
const pickedTitle: string | null = picked[0].title;
void pickedTitle;
// @ts-expect-error id was not selected
void picked[0].id;
// @ts-expect-error a number column takes a number
void shop.products.query({ where: { id: "1" } });
// @ts-expect-error text conditions do not apply to numbers
void shop.products.query({ where: { id: { contains: "1" } } });
void shop.products.query({ where: { tags: { has: "a" }, title: { startsWith: "a", orNull: true } } });
// @ts-expect-error a list of text takes text
void shop.products.query({ where: { tags: { has: 1 } } });
// @ts-expect-error a list is not compared as a whole
void shop.products.query({ where: { tags: ["a"] } });
// @ts-expect-error lists cannot be sorted
void shop.products.query({ orderBy: { tags: "asc" } });
// @ts-expect-error unknown column
void shop.products.query({ where: { price: 1 } });

import { sql } from "static-db-builder/engine/parquet/sql";
import { createClient as openIndex, loadManifest } from "static-db-builder/client";
import { s3 } from "static-db-builder/host/s3";
declare const BUCKET: {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; size: number } | null>;
  get(key: string, options: { range?: { offset: number; length?: number } }): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
};
const config = { indexes: {}, destination };
await openIndex(config, { from: "/", onRead: () => {} });
await openIndex(config, { from: new URL("https://a.test"), fetch: async (url: string) => new Response(url) });
await openIndex(config, { from: BUCKET, memory: new Map() });
const edge: Pick<Cache, "match" | "put"> = await caches.open("a");
await openIndex(config, { from: BUCKET, cache: edge, waitUntil: (work) => void work });
// @ts-expect-error A server can answer with a page instead of a file.
await openIndex(config, { from: "/", cache: edge });
await loadManifest(config, { from: s3({ region: "a", bucket: "b" }) });
await openIndex(config, { files: async () => null });
await openIndex(config);
await loadManifest(config, { memory: new Map() });
// @ts-expect-error from and files exclude each other
await openIndex(config, { from: "/", files: async () => null });
// @ts-expect-error fetch goes with a URL
await openIndex(config, { from: BUCKET, fetch: async (url: string) => new Response(url) });

const withSql = await createClient(
  {
    indexes: { products: grouped(products, { query: conditions(products) }) },
    queries: { sql: sql({ products: ["products_query", products] }) },
    destination: { host: workersAssets(), path: "d", manifest: "m.json", pin: { bundled: true } },
  },
  { files: async () => null },
);
const counted = await withSql.sql<{
  n: number;
}>`select count(*) as n from products where id > ${1}`;
const total: number = counted[0].n;
void total;
// @ts-expect-error objects are not SQL values
void withSql.sql`select ${{ a: 1 }}`;

import { csv } from "static-db-builder/source/csv";
csv("items.csv", { types: { code: "INTEGER" } });
csv({ items: "items.csv", shops: ["a.csv", "b.csv"] }, { types: { items: { code: "INTEGER" } } });
// @ts-expect-error types go by table when the tables have names
csv({ items: "items.csv" }, { types: { code: "INTEGER" } });

import { defineWorkload } from "static-db-builder/config";
defineWorkload({
  operations: {
    open: { queries: [1], run: async (db: typeof shop, id) => (await db.products.query({ where: { id } })).map((row) => row.id) },
  },
});
