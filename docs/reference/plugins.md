---
description: Authoring plugins for configuration, data sources, search engines, and storage hosts.
sidebar:
  order: 7
---

# Plugin development

Write a plugin to extend SDB with custom configuration presets, data formats, search engines, or storage backends.

| Goal | Plugin type |
|---|---|
| Populate config defaults or presets | [Config plugins](#config-plugins) |
| Read another data format | [Source plugins](#source-plugins) |
| Add a custom search engine | [Engine plugins](#engine-plugins) |
| Deploy to another storage backend | [Host plugins](#host-plugins) |

## Config plugins

A config plugin implements `ConfigPlugin` (from `static-db-builder/config`) with `name` and `config()`, and is registered in `plugins` inside `sdb.config.ts`.

```ts
import type { ConfigPlugin } from "static-db-builder/config"
import { exact } from "static-db-builder/engine/parquet"

export const defaults = (): ConfigPlugin => ({
  name: "defaults",
  config(written) {
    return {
      indexes: () => ({ items: { byId: exact("id") } }),
      ...(written.manifest ? {} : { manifest: "index.json" }),
    }
  },
})
```

- Explicit settings in `sdb.config.ts` always override plugin settings.
- If two plugins provide the same setting, SDB throws an error.
- `indexes`, `queries`, and `select` are merged per key, so two plugins can register searches for different tables.
- Return a function for `indexes` when computing searches from source metadata (such as column names); `sdb versions list` and `sdb versions deploy` skip calling it.

## Source plugins

A source plugin implements `SourcePlugin` (from `static-db-builder/build`) with `snapshot()`, exposing source data as DuckDB relations. Example for JSON Lines:

```ts
// jsonl.ts
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { describeSource, type SourcePlugin } from "static-db-builder/build"

export const jsonl = (path: string): SourcePlugin => ({
  async snapshot({ db, table = "input" }) {
    const version = createHash("sha256").update(await readFile(path)).digest("hex")
    const relation = `read_json('${path.replaceAll("'", "''")}', format = 'newline_delimited')`
    const schema = await describeSource(db, relation)
    return { version, primary: table, tables: { [table]: { relation, schema } } }
  },
})
```

Use it as `source: jsonl("./items.jsonl")` in `sdb.config.ts`. `snapshot()` runs once per build; multi-table snapshots must come from a consistent point in time. Because SDB executes the returned SQL relation, only use trusted plugins.

### `snapshot()` input and output

- **Input**: `db` (DuckDB build connection), `table` / `requested` (primary table and other requested tables from `indexes`—return at least these), `outDir` (public index output directory—never write raw source data here).
- **Return value**:
  - `version`: Content identifier such as a hash or version ID.
  - `createdAt` (optional): Creation timestamp exposed as `sourceCreatedAt` in the [manifest](client.md#manifest).
  - `primary`: Name of the primary table in `tables` (use `table` when provided).
  - `tables`: Record mapping table names to `{ relation, schema, untyped?, stored?, bytes? }`:
    - `relation`: SQL fragment valid after `FROM` (table name or table function such as `read_json(...)`), reflecting any row deletions or column renames.
    - `schema`: Column definitions from `describeSource(db, relation)`.
    - `untyped` (optional): Raw text column names for SDB to infer types using [CSV inference](config.md#column-types).
    - `stored` (optional): Set `true` for materialized database tables (enables multi-threaded reads); omit for views.
    - `bytes` (optional): Estimated table size in bytes for file-count planning.

## Engine plugins

An engine writes index files during builds and reads them at query time (for example, `exact()` and `query()` belong to the Parquet engine).

| Engine responsibility | SDB responsibility |
|---|---|
| Write and read index files | Infer and validate source column types |
| Choose file format and partitioning | Enforce host file-count and file-size limits |
| Define search options | Generate typed client code (`sdb.generated.ts`) |

An engine implements `EnginePlugin` (from `static-db-builder/plugin`) with `name`, `compile(input)`, and optional `validate(settings)` (pre-build validation) and `alternatives(input)` (candidates for `sdb optimize`). Search functions return a `SearchSetting` pointing to `plugin`.

### Example

Split client and build code into two modules so build-only dependencies are never bundled into the app.

Client module (`count-client.ts`):

```ts
import { separate, type LogicalSchema, type SeparateIndex } from "static-db-builder/plugin"

const engine = separate("count")

export const count = <Id extends string>(logical: LogicalSchema, id: Id) => ({
  engine,
  logical,
  contract: { id },
  bind: ({ files }: Parameters<SeparateIndex["bind"]>[0]) =>
    ({
      [id]: async () => Number(new TextDecoder().decode((await files("count.txt"))!)),
    }) as Record<Id, () => Promise<number>>,
})
```

Config/build module (`count.ts`):

```ts
import { writeFile } from "node:fs/promises"
import { callOf, type EnginePlugin, type SearchSetting, type SeparateIndex } from "static-db-builder/plugin"
import { count as client } from "./count-client.ts"

const plugin: EnginePlugin = {
  name: "count",
  async compile({ tables, reference, use }) {
    const indexes: Record<string, SeparateIndex> = {}
    const code: Record<string, string> = {}
    for (const [table, { schema, searches }] of Object.entries(tables)) {
      const [id, ...others] = Object.keys(searches)
      if (others.length) throw Error("Write count() once for " + table)
      indexes[table] = {
        ...client(schema, id),
        async write({ db, rows, out }) {
          const result = await db.runAndReadAll("select count(*) from " + rows)
          await writeFile(out + "/count.txt", String(result.value(0, 0)))
        },
      }
      const logical = `${use("static-db-builder/plugin", "logicalOf")}(${reference(table)})`
      code[table] = `${use("../count-client.ts", "count")}(${logical}, ${JSON.stringify(id)})`
    }
    return { indexes, code: { indexes: code } }
  },
}

export const count = (): SearchSetting => ({ plugin, code: callOf("./count.ts", "count") })
```

Usage in `sdb.config.ts` and the app:

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/parquet"
import { count } from "./count.ts"

indexes: { items: { byId: exact("id"), total: count() } }
```

```ts
await db.items.total() // 2
```

Paths passed to `use()` resolve relative to `sdb.generated.ts`; paths passed to `callOf()` resolve relative to `sdb.config.ts`. For published npm packages, pass the package specifier to both.

### Engine authoring checklist

- **Format versions**: Increment the version argument (e.g., `separate("count", 2)`) on breaking file-format changes so incompatible clients fail fast.
- **Host limits**: Respect `limits` passed to `write()` (max file size, max read bytes, remaining file budget, and HTTP Range support). Builds fail if total files exceed the host limit. Parquet tables run last and adjust to the remaining budget.
- **Range reads**: `bind()` always receives `files(path)` and also receives `range(path, offset, length)` when supported. Both are tracked by `onRead` and [`check`](../guides/check.md).
- **`check` compatibility**: `check` executes in Node.js without `baseURL`; ensure browser-oriented engines also run in Node.js.
- **Column completion**: Type search functions using `NoInfer` so `defineConfig<Rows>()` autocompletes column names:

```ts
export function mySearch<K extends string>(column: NoInfer<K>): SearchSetting<K>
```

- **`sdb benchmark` code output**: Attach `code: callOf("module", "fn", args)` to returned settings so `sdb benchmark` prints copyable config snippets.
- **`sdb optimize` support**: Return candidate configs from `alternatives(input)` (receiving all config searches, build `details`, and host limits). Each candidate has `{ name, about, searches, of, sameFiles? }`:
  - `name` / `about`: Display label and one-line trade-off summary.
  - `searches`: Replacement search definitions; `of` identifies the target path (e.g., `"indexes.items.byId"`) so mutually exclusive alternatives are not combined.
  - `sameFiles`: Set `true` when only read behavior changes so SDB skips rebuilding.
  - SDB discards any candidate whose results differ. To offer cross-engine replacements, inspect or declare `returns` (e.g., `"exact:id"`), which contracts identical row outputs for identical inputs.

### Fields

#### `compile(input)`

| Input / Output | Fields |
|---|---|
| Input | `tables` (per-table `{ schema, searches }` where `schema` maps columns to `{ kind, nullable }`), `queries` (plugin entries from top-level `queries`), `use(module, name)` (registers a deduplicated import in `sdb.generated.ts`), `reference(table, column?)` (emits a table or column reference) |
| Output | `indexes` (`Record<string, SeparateIndex>`), `code` (`{ indexes, queries }`), optional `queries` (map of `{ engine, client }`—requires a custom [`Engine`](#engine-and-enginebuilder)), optional `rules` (rule version numbers such as `{ japanese: 1 }`; bumps require `sdb build --update`), optional `builder` ([`EngineBuilder`](#engine-and-enginebuilder) overriding per-table `write()`) |

#### `SeparateIndex`

| Field | Description |
|---|---|
| `engine` | Value returned by `separate()` |
| `logical` | Table column types (obtain in generated client code via `logicalOf(table)` from `static-db-builder/plugin`) |
| `contract` | Optional JSON-serializable settings hashed into the build contract; mismatches fail before reading files |
| `write({ db, rows, out, limits })` | Reads `rows` via DuckDB `db` and writes one or more files into `out` (file names may use ASCII letters, digits, `_`, `.`, `-`). Any returned object is saved in the manifest |
| `bind({ files, range, baseURL, remember, layout, name, shared })` | Returns search methods for the table. `layout` is what `write()` returned. Use `remember(key, load)` to cache decoded metadata per client (or per version when [`memory`](client.md#reuse-a-version-between-requests) is passed). `name` is the configured table name. Tables that use the same engine share the `shared` map for the lifetime of the client |
| `verify(published, next)` | Optional hook receiving `write()` outputs of two indexes before a [reference comparison](../guides/check.md#compare-with-an-index-that-you-choose); throw if incompatible |

### Engine and EngineBuilder

Implement `Engine` and `EngineBuilder` only when sharing files across multiple tables or supporting top-level `queries`.

- **`Engine`** (runtime, passed as `engine` instead of `separate()`):
  - `name` (lowercase ASCII, digits, `-`), `format` (format version number), and `open(indexes, context, queries)` returning `{ indexes, queries }`.
  - `context` has type `OpenContext`: includes `files`, `range`, `baseURL`, `remember` (paths relative to the engine folder), plus `destination` (host and path), `metadata` (Promise of build `metadata()`), `ready` (whether `metadata` is available locally), `preload` (`Set` of preloaded names or `undefined`), and `shared` (whether `memory` was passed).
- **`EngineBuilder`** (build-time, returned as `builder` from `compile()`):
  - `start(setup)` receives `db`, `destination`, `version`, `limits`, and `sourceBytes`, and returns a writer `(ctx: WriteContext) => Promise<Written>` (SDB may invoke it twice to verify determinism).
  - Optional hooks: `adjustsFiles` (`true` if the engine fits remaining file budget and runs last), `verify(metadata, destination, candidate)`, `startup(metadata, destination)` (startup file paths counted in comparisons, or `null`), and `compare(before, after, sentinels, growth)` (custom comparison when only one engine is present; return `false` for defaults).
- **`WriteContext`** (passed to the writer returned by `start()`): `out` (engine output folder), `temp` (auto-cleaned scratch folder), `rows(table)` (SQL `FROM` name), `copied` (tables already materialized by SDB), `usedFiles` (files already consumed toward `limits.maxFiles`), and `verify` (whether to verify every written row).
- **`Written`** (returned by the writer; all fields except `metadata` are optional): `metadata()` (manifest metadata called after `inspect`), `inspect(path, data)` (per-file validator returning a group name), `expected` (byte sizes of files skipped by `inspect`), `count` (written file count), `preload` (names passed to `open()`), `constrained` (`{ requested, planned }` entries triggering budget warnings), `details` / `checked` (added to build output), and `verifyMs` (verification duration in ms).

## Host plugins

Pass a `HostPlugin` (from `static-db-builder/config`) to `host` in `sdb.config.ts`:

```ts
import type { HostPlugin, Storage } from "static-db-builder/config"

export const customHost = (): HostPlugin => ({
  delivery: "versioned",
  maxFiles: null,
  maxFile: 1024 ** 3,
  range: true,
  storage(use): Storage {
    const timeoutMs = use === "search" ? 5_000 : 60_000
    return {
      async read(path, range) { /* return { data, etag } or null */ },
      async write(path, data, { type, cache, expected }) { /* conditional write; return boolean */ },
      async list(prefix) { /* return { path, bytes }[] */ },
      async remove(path) { /* delete if present */ },
    }
  },
})
```

| Field | Description |
|---|---|
| `delivery`, `maxFiles`, `maxFile`, `range` | Required host capabilities. See [Limits](hosts.md#limits) |
| `reserveFiles` | Optional portion of `maxFiles` reserved for non-index site files |
| `directory` | Optional local staging directory (default `./public/sdb`, or `./.sdb/build/data` when `delivery` is `"versioned"`) |
| `storage(use)` | Returns a `Storage` implementation for `sdb deploy`, `sdb versions`, and server-side `from`. When `use` is `"search"`, use shorter read timeouts than during deploys |

### `Storage` methods

All paths are `/`-separated and relative to the index root:

| Method | Contract |
|---|---|
| `read(path, range)` | Returns `{ data, etag }` (`data` is an `ArrayBuffer`) or `null` if missing. When `range` (`{ offset, length }`) is passed, returns only that slice |
| `write(path, data, { type, cache, expected })` | Writes with `Content-Type` (`type`) and `Cache-Control` (`cache`), returning `true`. Returns `false` without writing if `expected` does not match |
| `list(prefix)` | Returns `{ path, bytes }[]` for all objects under `prefix` |
| `remove(path)` | Deletes the object if it exists (no-op if missing) |

`expected` prevents concurrent deploys from clobbering each other:

- **ETag string**: write only if the current ETag matches.
- **`null`**: write only if no object exists at `path`.
- **Omitted**: overwrite unconditionally.

Implement `expected` atomically using your storage backend's conditional-write primitive (never read-then-write in two separate requests).
