---
description: Write plugins for settings, sources, engines, and hosts.
sidebar:
  order: 6
---

# Writing plugins

SDB has three kinds of parts: a source reads the data, an engine builds and reads the index, and a host holds the files. There are also config plugins, which fill in part of the config. All of them are plain objects with a fixed shape, so you can write your own.

## Config plugins

A plugin for `plugins` is an object with a `name` and a `config()` function that returns part of the config. Its type is `ConfigPlugin` from `static-db-builder/config`. `config()` receives the settings written in `sdb.config.ts`.

- Settings in `sdb.config.ts` win over the ones from plugins.
- If two plugins return the same setting, SDB reports an error.
- For `indexes`, `queries`, and `select`, both rules apply to each entry. For example, two plugins can set searches for different tables in `indexes`.
- To choose `indexes` by looking at the source data, return a function as `indexes`. `sdb versions list` and `sdb versions deploy` do not call it, so you can go back to an earlier version without the source data.

## Source plugins

To read data in another format, implement `SourcePlugin` from `static-db-builder/build`. This one reads a JSON Lines file:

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

Write `source: jsonl("./items.jsonl")` in the config. `snapshot()` is called once per build. It returns tables as DuckDB relations that can be read on the connection `db`, all from one version of the data. SDB runs the SQL you return, so only use source plugins you trust.

`snapshot()` receives:

| Field | Description |
|---|---|
| `db` | The DuckDB connection of the build |
| `table`, `requested` | The first table in `indexes`, and the others. Return at least these |
| `schema` | `schema` in the config |
| `outDir` | Folder of the index. Do not write source data there, because it is published |

It returns:

| Field | Description |
|---|---|
| `version` | Text that identifies the content of the data, such as a hash or a version ID |
| `createdAt` | When this version was created. Optional. It becomes `sourceCreatedAt` in the [manifest](client.md#manifest) |
| `primary` | Name of the main table. It must be in `tables`. Use `table` when it is given |
| `tables` | The tables by name. See the next table |

Each table has:

| Field | Description |
|---|---|
| `relation` | What to write after `FROM` in SQL, such as a table name or a call of `read_json()`. Apply deletes and column renames before returning it |
| `schema` | Its columns: the result of `describeSource(db, relation)` |
| `untyped` | Names of columns that hold raw text. SDB chooses their types from the values, as for [CSV](config.md#column-types). Optional |
| `stored` | `true` for a table that is stored in a database, not a view. SDB then reads it with several threads. Optional |
| `bytes` | Size of the table in bytes, used to estimate the number of files. Optional |

The types also have `unnamed` and `reusableFiles`, which the built-in sources use. Leave them out.

## Engine plugins

`exact()` and `query()` are functions of the Parquet engine. An engine is a plugin that writes the index files and reads them in the app. It decides the file format, how files are split, how they are read, and the search settings. SDB decides the column types of the source data, checks the number and size of the files the engine wrote, and generates the code for the app.

To store the index in another format, follow `EnginePlugin` from `static-db-builder/plugin`. The functions you write in the config return an object with `plugin` and the settings of your plugin.

| Function | Description |
|---|---|
| `validate(settings)` | Finds mistakes in the settings before the source data is read. Optional |
| `compile(input)` | Takes the columns and settings of the tables, and returns the index declarations for the build and the code to generate |
| `alternatives(input)` | Returns other settings that should give the same results, for `sdb optimize` to build and measure. Optional |

- An index declaration is an object with `engine`, `write`, which writes the files, and `bind`, which returns the search function for the app. Its type is `SeparateIndex`. Set `engine` to the result of `separate("name")`.
- When you change the file format so that earlier indexes cannot be read, raise the number, as in `separate("name", 2)`. Opening an index with a different number is an error.
- Load functions for the generated code with `input.use("module", "function")`. It returns the name to write in the code. If another plugin loads a function with the same name, SDB gives it a different one, such as `exact2`.
- `write` receives `limits` with the maximum file size, the maximum size of one read, the number of files left, and whether the host can read byte ranges. Parquet tables are written last and use the files that are left. If the total exceeds the limit of the host, the build stops.
- `bind` receives `files(path)`, which reads a whole file. If the app passes `range` to `createClient`, it also receives `range(path, offset, length)`, which reads part of a file. Reads with either one are counted by `onRead` and by the search checks.
- If the function in the config adds `code: callOf("module", "function", args)` to its result, `sdb benchmark` can show the code to write in `sdb.config.ts`. Import `callOf` from `static-db-builder/plugin`. Without `code`, the benchmark tells the user to copy it from the benchmark file.
- `alternatives` receives every search in the config, what your builder returned as `details` for the settings it starts from, and the limits of the host. Each alternative has a `name`, one line in `about` on its advantages and disadvantages, and the `searches` to replace. Set `of` to the search it belongs to, such as `"indexes.items.byId"`, so that alternatives of one search are not combined with each other. Set `sameFiles: true` when the index files stay byte for byte the same and only the client reads them differently, such as a setting under `access`. SDB then measures the alternative on the files it already built, without another build. SDB drops an alternative when any result differs, so offer only settings that keep the results.
- To let another engine stand in for a search, add `returns` to the result of the function in the config. It is a text that names what the search returns, such as `"exact:id"`. Two settings with the same text must return the same rows for the same call. `alternatives` of every engine sees the settings of all engines, and can offer its own search for one with a `returns` it covers.
- To complete column names in the config, declare the search function with `<K extends string>`, type the column argument as `NoInfer<K>`, and return `SearchSetting<K>`.
- Searches in `check` run in Node.js. If your engine uses a browser library, also provide a way to run it in Node.js when `baseURL` is not passed.
- Files go in `<engine name>/<table>/` inside the folder of the build. See [File layout](internals.md#file-layout). `engines` in `manifest.json` records the format number and the plugin's own information under the name of each engine.
- To lay out the files of several tables together, implement `Engine` and `EngineBuilder`. The Parquet engine works this way.

### Example

This engine stores the number of rows of a table in a text file. It has two files, because the app must not load the code for the build. The first one is for the app:

```ts
// count-client.ts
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

The second one is for the config. It adds `write()` and generates the code that calls the first one:

```ts
// count.ts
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

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/parquet"
import { count } from "./count.ts"

indexes: { items: { byId: exact("id"), total: count() } }
```

```ts
await db.items.total() // 2
```

Module paths passed to `use()` and `callOf()` are written to files as they are. Paths for `use()` start from the folder of the generated file, and paths for `callOf()` from the folder of the config. For a published package, write the package name.

One table can have searches from different engines.

```ts
indexes: { articles: { byId: exact("id"), search: pagefind({ /* … */ }) } }
```

### Fields

`compile(input)` receives:

| Field | Description |
|---|---|
| `tables` | The searches of your plugin by table, each as `{ schema, searches }`. `schema` has the type of every column, as in `{ id: { kind: "integer", nullable: false } }` |
| `queries` | The searches of your plugin in `queries` of the config |
| `use(module, name)` | Imports `name` in the generated file and returns the name to write in the code |
| `reference(table, column)` | Code for a declared table, or for one of its columns if you pass `column` |

It returns:

| Field | Description |
|---|---|
| `indexes` | Index declarations by table |
| `queries` | Declarations for `queries`, by name. Each has `engine` and `client()`, which returns the search. Needs your own `Engine`. Optional |
| `code` | The same declarations as code, as `{ indexes, queries }` |
| `rules` | Version numbers of rules that decide the results, by name, as in `{ japanese: 1 }`. When a number changes, the next build stops until the user runs `sdb build --update`. Optional |
| `builder` | An `EngineBuilder`. Optional. By default, SDB calls `write()` of each declaration |

A `SeparateIndex` has:

| Field | Description |
|---|---|
| `engine` | The result of `separate()` |
| `logical` | The column types of the table. In generated code, `logicalOf(table)` from `static-db-builder/plugin` returns them |
| `contract` | Settings that the files depend on, as plain data. An app built with other settings reports an error instead of reading the files. Optional |
| `write({ db, rows, out, limits })` | Reads the relation `rows` on the DuckDB connection `db`, and writes at least one file to the folder `out`. File names can have ASCII letters, digits, `_`, `.`, and `-`. If it returns an object, SDB puts it in the manifest |
| `bind({ files, range, baseURL, remember, layout })` | Returns an object with the search functions by name. `layout` is what `write()` returned. `remember(key, load)` calls `load` once per client, or once per version if the app passes [`memory`](client.md#reuse-a-version-between-requests) |
| `verify(published, next)` | Compares what `write()` returned for the published index and for the new one, before a [comparison](../guide/check.md#compare-with-an-index-that-you-choose). Throw if the two cannot be compared. Optional |

### Engine and EngineBuilder

Implement these two when the tables of your engine share files, or when it has searches for `queries`. Most engines do not need them.

`Engine` runs in the app. Set it as `engine` in each declaration, in place of the result of `separate()`.

| Field | Description |
|---|---|
| `name`, `format` | Name of the engine, in lowercase ASCII letters, digits, and `-`, and the number of the file format |
| `open(indexes, context, queries)` | Opens all searches of the engine at once, and returns them as `{ indexes, queries }` |

`context`, whose type is `OpenContext`, has `files`, `range`, `baseURL`, and `remember` as in `bind()`. Paths start from the folder of the engine. It also has:

| Field | Description |
|---|---|
| `destination` | Host and folder of the index |
| `metadata` | A promise of what `metadata()` returned in the build |
| `ready` | Whether `metadata` is available without a request |
| `preload` | Names that the build returned as `preload`, as a `Set`. Missing when the client did not read them |
| `shared` | Whether the app passed `memory` |

`EngineBuilder` runs in the build. Return it as `builder` from `compile()`.

| Field | Description |
|---|---|
| `start(setup)` | Receives `db`, `destination`, `version`, `limits`, and `sourceBytes`, and returns a function that writes the files. SDB may call that function twice, to check that both results are the same |
| `adjustsFiles` | `true` if the engine fits its number of files to what other engines leave. It then writes after them. Optional |
| `verify(metadata, destination, candidate)` | Throws if the declarations do not match an existing index. Optional |
| `startup(metadata, destination)` | Paths that the client reads before the first search, for the comparison to count, or `null`. Optional |
| `compare(before, after, sentinels, growth)` | Replaces the limits on growth in the comparison when this is the only engine. Return `false` to use the default. Optional |

The function from `start()` receives a `WriteContext`:

| Field | Description |
|---|---|
| `out` | Folder for the files of the engine |
| `temp` | Folder for work files. SDB deletes it after the build |
| `rows(table)` | Name of the relation with the rows of a table |
| `copied` | Relations that are already copied to the build, so that you do not need to copy them again |
| `usedFiles` | Number of files already used within `limits.maxFiles` |
| `verify` | Whether to check every row you wrote |

It returns a `Written`. Only `metadata` is required:

| Field | Description |
|---|---|
| `metadata()` | Returns the object to put in the manifest. Called after `inspect` has seen every file |
| `inspect(path, data)` | Checks a file and returns the name of the group to count it in |
| `expected` | Files that `inspect` does not need to see, by path with their size in bytes |
| `count` | Number of files written |
| `preload` | Names to pass to `open()` as `preload` |
| `constrained` | Tables with fewer files than planned because of the limit, as `{ requested, planned }` by name. The build shows a warning |
| `details`, `checked` | Objects to add to the result of the build |
| `verifyMs` | Time spent checking rows, in milliseconds |

## Host plugins

To use another place, write an object of type `HostPlugin` in `host`. The type is exported from `static-db-builder/config`.

| Field | Description |
|---|---|
| `delivery`, `maxFiles`, `maxFile`, `range` | Required. See [Limits](hosts.md#limits) |
| `reserveFiles` | Number of files to leave free within `maxFiles`. Optional |
| `directory` | Folder on your machine where the build writes the index. Optional. The default is `./public/sdb`, or `./.sdb/build/data` when `delivery` is `"versioned"` |
| `storage(use)` | Returns functions that read, write, list, and delete files at the host. `sdb deploy`, `sdb versions`, and `hostFiles` need it. Without it, SDB only builds the files. `use` is `"search"` when `hostFiles` opens the host, where a read should give up sooner than in a deploy |

`storage()` returns an object of type `Storage`. Paths start from the root of the index and use `/`.

| Function | Description |
|---|---|
| `read(path, range)` | Returns `{ data, etag }`, or `null` if there is no such file. `data` is an `ArrayBuffer`. `range` is `{ offset, length }`. Without it, return the whole file |
| `write(path, data, { type, cache, expected })` | Writes the file and returns `true`. `type` is the content type, and `cache` the value of `Cache-Control`. If `expected` is an ETag, write only if the file still has it. If it is `null`, write only if there is no file. Otherwise, write nothing and return `false` |
| `list(prefix)` | Returns every file under the folder `prefix`, as `{ path, bytes }[]` |
| `remove(path)` | Deletes the file. Does nothing if there is no such file |

`sdb deploy` switches versions with `write()` and `expected`. The host must compare and write in one step. If it checks first and writes later, two deploys at the same time can overwrite each other.
