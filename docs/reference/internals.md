---
description: Manual schema declarations, low-level Parquet API, index partitioning, format versions, and custom publishing.
sidebar:
  order: 10
---

# Internals and low-level API

This page covers manual schema declarations, the low-level Parquet table API, index partitioning, format versioning, and custom publishing.

- [Declare columns in code](#declare-columns-in-code): share typed table declarations between build and app without `sdb.generated.ts`
- [Low-level table declarations](#low-level-table-declarations): write custom query extractors and row filters as functions
- [Index partitioning](#index-partitioning): how SDB partitions Parquet files, enforces the file budget, and versions formats
- [Write your own upload](#write-your-own-upload): publish versioned builds with a custom upload callback

## Declare columns in code

Instead of letting `sdb build` infer column types and generate `sdb.generated.ts`, you can declare table schemas explicitly in a shared module imported by both `sdb.config.ts` and your app.

```ts
// search-spec.ts
import { integer, table, text } from "static-db-builder"
import { allRows, parquet, exact, prefix } from "static-db-builder/engine/parquet/client"
import { workersAssets } from "static-db-builder/host/workers-assets"

const articles = table({ id: integer(), title: text() })
export const spec = {
  indexes: {
    catalog: parquet(articles, {
      byId: exact(articles.id),
      suggest: prefix(articles.title),
      all: allRows(articles, { order: ["id"] }),
    }),
  },
  destination: {
    host: workersAssets(),
    pin: { bundled: true }, // { bundled: true } for app-bundled assets, { current: true } for versioned deploys, or { version } to pin one version
    path: "data",
    manifest: "manifest.json",
  },
} as const
```

```ts
// sdb.config.ts
import { parquet } from "static-db-builder/source/parquet"
import { spec } from "./search-spec.ts"

export default {
  ...spec,
  source: parquet("./articles.parquet"),
  outDir: "./dist",
}
```

Running `sdb build` writes the index to `dist/data`. Open it in your app using `createClient`:

```ts
import { createClient } from "static-db-builder/client"
import { spec } from "./search-spec.ts"

const db = await createClient(spec, {
  async files(path) {
    const res = await fetch("/" + path)
    if (res.status === 404) return null
    if (!res.ok) throw Error(String(res.status))
    return res.arrayBuffer()
  },
})
const hits = await db.catalog.suggest("map") // { id: number, title: string }[]
const rows = await db.catalog.byId(42)       // passing a string is a type error
const list = await db.catalog.all()
```

### Column types

| Constructor | Runtime type | Notes |
|---|---|---|
| `text()` | `string` | |
| `integer()`, `real()` | `number` | |
| `bigint()` | `bigint` | Signed 64-bit |
| `boolean()` | `boolean` | |
| `date()` | `Date` | Midnight UTC |
| `timestamp()` | `Date` | Millisecond precision; sub-millisecond values fail the build |
| `bytes()` | `Uint8Array` | BLOB column; cannot be indexed, filtered, or sorted |
| `struct({ name: text(), size: integer() })` | Plain object | STRUCT column (fields may be `null`); cannot be indexed, filtered, or sorted |
| `list(text())` | Array | Composable with `struct()` |
| `nullable(text())` | `string \| null` | Allows `null` values |

- Every source column must be declared; missing columns, type mismatches, or `null` values in non-nullable columns fail the build.
- Columns indexed with `exact()` or `prefix()` cannot contain `null`; filter out `null` rows from the source data first.
- Apply `layout` overrides from `sdb optimize` in the build config as `tables: { byId: { layout: { buckets: 16 } } }`.

See the [examples directory](https://github.com/udus122/static-db-builder/tree/main/examples) for geospatial and array examples.

## Low-level table declarations

For custom key extractors and runtime predicates, use the low-level API from `static-db-builder/engine/parquet/internals` (internal API—may change in any release).

```ts
// search-spec.ts
import { exact } from "static-db-builder/engine/parquet/client"
import { type Destination } from "static-db-builder/engine/parquet/internals"
import { workersAssets } from "static-db-builder/host/workers-assets"

type Item = { id: string; label: string; category: string }
type Query = { value: string; categories: Set<string> }

export const indexes = {
  byLabel: exact<Query, Item>("label", {
    key: (q) => q.value,
    order: ["id"],
    accept: (q, row) => q.categories.has(row.category),
  }),
}
export const auxiliary = { categories: { kind: "plain", order: ["category"] } } as const
export const destination: Destination = {
  host: workersAssets(),
  path: "data",
  manifest: "meta.json",
  pin: { bundled: true },
}
```

Index names (such as `byLabel`) must be unique across all tables.

### Prefix search example

```ts
import { prefix } from "static-db-builder/engine/parquet/client"
import { createTableClient } from "static-db-builder/engine/parquet/internals"
import manifest from "./out/data/v.json" with { type: "json" }

const indexes = { suggest: prefix("labels", "label", { order: ["id"] }) }
// files(path) fetches files of the same version as ArrayBuffers
const db = await createTableClient({ indexes, destination }, { files, manifest })
const rows = await db.suggest("Wa")
```

### Open an index

Open low-level declarations with `createTableClient`, passing the same `indexes`, `auxiliary`, and `destination` used at build time:

```ts
import { createTableClient } from "static-db-builder/engine/parquet/internals"
import { indexes, auxiliary, destination } from "./search-spec.ts"

const db = await createTableClient({ indexes, auxiliary, destination }, { files })
const rows = await db.byLabel({ value: "sample", categories: new Set(["guide"]) })
const categories = await db.categories.all<{ category: string }>()
```

- `files` and `range` follow the same contract as [`createClient` options](client.md#options).
- On Cloudflare Workers, create a client per request; pass the result of `loadManifest({ destination }, { files })` as `manifest` to avoid repeated manifest reads.
- Row types such as `Item` are unchecked casts—SDB does not validate them against source data.

For short prefix queries that match many rows when you only display top results, you can precompute a ranked auxiliary table using `lookup()` or `all()` from `static-db-builder/engine/parquet/internals` (e.g., `auxiliary: { ranked: lookup("key", { order: ["rank"] }) }` queried via `db.ranked.get(key)`, or `all("code")` for full-table reads).

### Replace the planner

The planner decides file partitioning and query file resolution. Pass the same custom `planner` to both build and client:

```ts
import { readPlanner, type Planner } from "static-db-builder/engine/parquet/internals"

export const planner: Planner = {
  plan(indexes, auxiliary) {
    const tables = readPlanner.plan(indexes, auxiliary)
    const labels = tables.byLabel
    if (labels.kind === "hash") labels.buckets = 16
    return tables
  },
}
```

| Field | Description | Passed to |
|---|---|---|
| `plan` | Computes partition layout | Build and client |
| `open` | Resolves which files a query reads | Build and client |
| `verify` | Checks plan compatibility against the manifest | Build and client |
| `write` | Writes output files (default: `defaultPlanner.write`) | Build only |

Custom planners control Parquet file partitioning only; file and manifest formats cannot be changed.

## Build

Import shared declarations in `sdb.config.ts`:

```ts
// sdb.config.ts
import { fdl } from "static-db-builder/source/fdl"
import { indexes, destination, auxiliary } from "./search-spec.ts"

export default {
  source: fdl("https://example.org/items/"),
  table: "items",
  indexes,
  destination,
  outDir: "out",
  auxiliary,
}
```

### sdb build and build()

Run `npx sdb build` in the config directory (install `tsx` if your TypeScript uses syntax Node.js cannot execute directly, such as extensionless imports). On failure, the previous index stays intact. `sdb deploy` does not support manual schema configs—upload files directly or use [`publish()`](#write-your-own-upload).

From a script, call `build()`:

```ts
import { build } from "static-db-builder/engine/parquet/internals"
import config from "./sdb.config.ts"

await build(config)
```

| Setting | Description |
|---|---|
| `source` | [Source data](config.md#source-data), or `{ catalog: "./items.db", version: "local" }` for a local DuckDB database (bump `version` when data changes) |
| `table` | Primary table name for `indexes` |
| `auxiliary` | Additional tables exposed on the client |
| `documents` | For `inverted()`, table whose rows define the document count (defaults to distinct values of the `document` column) |

With an `fdl()` version range such as `^2`, SDB stays on compatible versions until you update the range, and fails if the pinned version is withdrawn or expired.

### Use the same searches for CSV and Parquet

With manual declarations, CSV columns are read as text by default (preserving leading zeros such as `001`); declare nullable columns with `nullable(text())`.

```ts
// sdb.config.ts
import { table, text } from "static-db-builder"
import { contains, exact, parquet, prefix } from "static-db-builder/engine/parquet/client"
import { csv } from "static-db-builder/source/csv"
import { workersAssets } from "static-db-builder/host/workers-assets"

const items = table({ id: text(), title: text(), category: text() })
export default {
  source: csv("./items.csv"),
  indexes: {
    items: parquet(items, {
      byId: exact(items.id),
      suggest: prefix(items.title),
      search: contains(items.title, { filterBy: items.category }),
    }),
  },
  destination: {
    host: workersAssets(),
    path: "data",
    manifest: "manifest.json",
    pin: { bundled: true },
  },
  outDir: "./dist",
} as const
```

To switch to Parquet, replace `source` with `input("./items.parquet")` (`import { parquet as input } from "static-db-builder/source/parquet"`); query calls remain identical (`db.items.byId("001")`, `db.items.suggest("Water")`, `db.items.search("speaker", { where: { category: "audio" } })`).

- Override CSV column types with `csv("./items.csv", { types: { price: "BIGINT" } })` and match the schema declaration (`price: bigint()`).
- For [`contains` with `select`](search.md#return-only-some-columns), import `containsSelect` from `static-db-builder/engine/parquet/client`: `containsSelect(items.title, [items.id], { normalize, tokenize, position, order })`.
- For multiple tables, pass `source: parquet({ items: "items.parquet", cities: "cities.parquet" })` with `table: "items"` and reference other tables in `auxiliary` or `documents`.
- Do not modify source files while a build is running. Source snapshots remain in `.sdb/sources/`—do not commit or deploy `.sdb/`.

### Point to Parquet files directly

You can also pass raw Parquet file paths and a manual `version` without a source helper (bump `version` whenever file contents change):

```ts
const source = { files: ["./part-b.parquet", "./part-a.parquet"], version: "v1" }
const indexes = {
  byLabel: exact<string, Item>("label", { key: (q) => q, accept: () => true }),
}
await build({ source, indexes, destination, outDir: "./dist" })
```

All files must share identical column names, order, and types (optionally enforced via `columns`). `schema`, `table`, `documents`, and `auxiliary` are unavailable in this mode, and `exact` requires a text column. Equal keys preserve file order unless `order` is set.

## Index partitioning

SDB partitions Parquet indexes to keep per-query reads within `limits.maxReadBytes` (default `64 KiB`) while staying within the host's `maxFiles` and `maxFile` caps. Exact sizing thresholds and internal file layouts are implementation details and may change between releases.

- **`exact()`**: Rows are hash-partitioned (using the [Iceberg bucket transform](https://iceberg.apache.org/spec/#bucket-transform-details) for text, preserving leading zeros). Skewed keys that exceed the read budget are promoted to dedicated files recorded in the manifest. On hosts supporting HTTP Range requests, if file count would exceed `maxFiles`, SDB falls back to larger range-read files with row-group offsets stored in the manifest.
- **`prefix()`**: Rows are sorted by the indexed column (breaking ties by `order`—end `order` with a unique column for deterministic ordering) into contiguous range partitions. SDB records each partition's min/max key in a directory stored inline in the manifest, in a single external file, or paged across multiple files depending on size (configurable via `layout.fileList`).
- **`contains()` and `inverted()`**: Split into hash-partitioned term dictionaries and posting tables. High-frequency terms move to dedicated files, and when `filterBy` is configured, large terms exceeding `unfilteredDf` are further split by filter value. Empty partitions are omitted and recorded in the manifest so queries return `[]` without a read. `contains` with `select` stores compact match positions instead of full rows.
- **Compression & layout**: Parquet files use Zstandard compression (`layout.zstdLevel`, `1` to `22`, default `9` for filtered postings and `3` otherwise; not configurable on range-read tables). Files live under `<build>/<engine>/<table>/<search>/` alongside `manifest.json` (or under `builds/<revision>/` for versioned deploys). Table and search names must not differ only by letter case.

### Check the file budget

Inspect `fileBudget` in the return value of `buildProject()` / `build()` (or the `SDB audit` log line) to see how files were allocated:

| Field | Description |
|---|---|
| `limit` | Maximum allowed files |
| `used` | Total files written, including the manifest |
| `constrained` | Tables capped below their requested bucket count (`{ requested, planned }`) |
| `queries` | Number of queries run during verification |

SDB allocates files to smaller tables first regardless of config order. Per-table counts appear in `engines.parquet.allocation`, and prefix directory counts in `engines.parquet.directories`.

### Format versions

Manifests and version metadata carry integer format version numbers. Clients refuse to open indexes with unrecognized format versions.

| Location | Covers |
|---|---|
| `format` in `manifest.json` | Top-level manifest schema |
| `engines.<name>.format` in `manifest.json` | Engine files and engine metadata |
| `format` in `current/<number>.json` | Active-version pointer file |
| `format` in `versions/<number>/<revision>.json` | Uploaded version record |

When an SDB update bumps a format version:

1. Run `npx sdb build` (required before `sdb deploy` succeeds).
2. Deploy both the new index and updated app; until then, deployed apps continue reading the previous version.

- To roll back to an older format version, run `sdb versions deploy` using the SDB version that uploaded it.
- `sdb versions prune` retains versions still referenced by deployed apps, including apps running an older SDB release.
- If multiple projects deploy to the same bucket prefix, upgrade SDB in all of them together (deployed apps remain unaffected, while older CLIs may fail).

## Write your own upload

When deploying to an unsupported storage backend or using manual schema declarations, pass an upload function to `built.publish(put)` on the build result:

```ts
import { objectStorage } from "static-db-builder/host/object-storage"
import { createTableClient } from "static-db-builder/engine/parquet/internals"

// Publisher (config.destination uses host: objectStorage())
const built = await build(config)
if (!built.publish) throw Error("Object storage host required")
await built.publish(put)

// App (files reads from the same root)
const db = await createTableClient(
  {
    indexes,
    destination: {
      host: objectStorage(),
      path: "data",
      manifest: "v.json",
      pin: { current: true },
    },
  },
  { files },
)
```

- `put` must throw on any upload failure.
- Use a dedicated directory per index and avoid concurrent publishes.
- `publish()` uploads all files under `builds/<revision>/` before updating `current.json` (or `current/<number>.json` for `buildProject()`).
- Clients with `pin: { current: true }` read `current.json` once on startup; use `pin: { version }` to pin a specific revision.
