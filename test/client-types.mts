import { workersAssets } from "static-db-builder/host/workers-assets";
import { exact, exactThenText, fullText, type Destination } from "static-db-builder";
import { createTableClient as createClient } from "static-db-builder/client";
type Item = { id: string; label: string; zone: string };
type Query = { value: string };
const match = {
  key: (q: Query) => q.value,
  accept: (_q: Query, _row: Item) => true,
  order: ["id"],
};
const indexes = {
  byName: exact("label", match),
  byText: fullText("label", {
    ...match,
    document: "id",
    filterBy: "zone",
    filterValues: () => new Set<string>(),
    maxTerms: 8,
    unfilteredDfLimit: 1,
    tokenize: "bigram",
  }),
};
const queries = { search: exactThenText(indexes, { exact: "byName", text: "byText" }) };
const destination: Destination = {
  host: workersAssets(),
  path: "data",
  manifest: "index.json",
  pin: { bundled: true },
};
const db = await createClient(
  { indexes, queries, destination, auxiliary: { cities: { kind: "plain", order: [] } } },
  { files: async () => null },
);
const q = { value: "abc" };
const a: Item[] = await db.byName(q);
const b: Item[] = (await db.byText(q)).map((hit) => hit.row);
const c: Item[] = await db.cities.all<Item>();
const d: string[] = await db.search([q], {
  resolveExact: (_, rows) => rows[0]?.id ?? null,
  resolveText: (_q, _exact, hits) => hits[0].row.id,
});
// @ts-expect-error wrong query
await db.byName(42);
// @ts-expect-error unknown index
await db.notDeclared(q);
// @ts-expect-error unknown result property
a[0].missing;

// @ts-expect-error The Parquet reader owns the decoder.
await createClient({ indexes, destination }, { files: async () => null, compressors: {} });
// @ts-expect-error The planner owns the hot-key threshold.
fullText("label", {
  ...match,
  document: "id",
  filterBy: "zone",
  filterValues: () => new Set<string>(),
  tokenize: "bigram",
  unfilteredDfLimit: 1,
  maxTerms: 1,
  hotDf: 2,
});

import { prefix, all } from "static-db-builder";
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

import {
  table,
  integer,
  text,
  date,
  timestamp,
  bigint,
  real,
  boolean,
  list,
  nullable,
  type InferRow,
} from "static-db-builder";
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
      search: fullText(articles.title, { document: articles.id, filterBy: articles.zone }),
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
const size: bigint = (await typed.search("ab", { where: { zone: "Z" } }))[0].row.bytes;
// @ts-expect-error a numeric key cannot be looked up as a string
await typed.find("1");
// @ts-expect-error a nullable string may not be present
const required: string = article.zone;
// @ts-expect-error rows never include plugin columns
(await typed.search("ab"))[0].row.g;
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

import { build } from "static-db-builder/build";
await build({
  indexes: {
    suggest: prefix(articles.title),
    byId: exact(articles.id),
    search: fullText(articles.title, { document: articles.id, filterBy: articles.zone }),
  },
  auxiliary: { articles: all(articles, { order: [articles.id] }) },
  destination,
  source: { files: ["articles.parquet"], version: "1" },
  outDir: "dist",
});

const [scored] = await db.byText(q);
const score: number = scored.score;
const matched: string[] = scored.matchedTerms;
// @ts-expect-error dictionary metadata is internal
scored.idf;
// @ts-expect-error posting keys are not user columns
scored.row.g;

const both = await db.byText(q, { includeUnfiltered: true });
const filteredRow: Item = both.filtered[0].row;
const global: Item = both.unfiltered[0].row;
const result: number[] = await db.search([q], {
  includeUnfiltered: true,
  resolveExact: () => null,
  resolveText: (_, __, candidates) => candidates.unfiltered[0].score,
});
// @ts-expect-error no second set of candidates by default
(await db.byText(q)).unfiltered;

// @ts-expect-error only the declared query is exposed, not dictionary internals
db.byText.terms(q);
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
import {
  integer as int,
  table as declare,
  text as str,
  nullable as opt,
  list as many,
} from "static-db-builder";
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
// @ts-expect-error lists cannot be sorted
void shop.products.query({ orderBy: { tags: "asc" } });
// @ts-expect-error unknown column
void shop.products.query({ where: { price: 1 } });

import { sql } from "static-db-builder/engine/parquet/sql";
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
