---
description: Write plugins for settings, sources, engines, and hosts.
sidebar:
  order: 6
---

# Plugin development

Write a plugin when you want to use a data format, a kind of search, or a storage that SDB does not support.

| What you want | Plugin |
|---|---|
| Fill in part of the config | [Config plugins](#config-plugins) |
| Read data in another format | [Source plugins](#source-plugins) |
| Search in another way | [Engine plugins](#engine-plugins) |
| Put the files in another storage | [Host plugins](#host-plugins) |

## Config plugins

Make an object with `name` and `config()`, and write it in `plugins` of the config. `config()` receives the settings in `sdb.config.ts`, and returns the settings to add. The type is `ConfigPlugin` from `static-db-builder/config`.

- Settings in `sdb.config.ts` win over the ones from plugins.
- If two plugins return the same setting, SDB reports an error.
- For `indexes`, `queries`, and `select`, SDB checks each entry inside. Two plugins can add searches for different tables to `indexes`.
- To decide the searches from the source data, such as its columns, return a function as `indexes`. `sdb versions list` and `sdb versions deploy` do not call it.

## Source plugins

Write `snapshot()`, which returns the source data as DuckDB tables. The type is `SourcePlugin` from `static-db-builder/build`. This example reads a JSON Lines file.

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

Write `source: jsonl("./items.jsonl")` in the config.

`snapshot()` is called once for each build. If you return several tables, their data must be from the same point in time. SDB runs the SQL that the plugin returns, so use only plugins you trust.

`snapshot()` receives:

| Field | Description |
|---|---|
| `db` | The DuckDB connection of the build |
| `table`, `requested` | The first table in `indexes`, and the others. Return at least these |
| `outDir` | Folder of the index. Do not write source data there, because it is published |

It returns:

| Field | Description |
|---|---|
| `version` | Text that identifies the content of the data, such as a hash or a version ID |
| `createdAt` | When this version was created. Optional. It becomes `sourceCreatedAt` in the [manifest](client.md#manifest) |
| `primary` | Name of the main table. It must be in `tables`. Use `table` when it is given |
| `tables` | The names of the tables and what they contain |

Write these for each table in `tables`:

| Field | Description |
|---|---|
| `relation` | What to write after `FROM` in SQL, such as a table name or a call of `read_json()`. If rows were deleted or columns renamed, return the result after those changes |
| `schema` | Its columns: the result of `describeSource(db, relation)` |
| `untyped` | Names of columns that hold raw text. SDB chooses their types from the values, as for [CSV](config.md#column-types). Optional |
| `stored` | `true` for a table stored in a database. Leave it out for a view. When it is `true`, SDB reads the table with several threads. Optional |
| `bytes` | Size of the table in bytes, used to estimate the number of files. Optional |

The types also have `unnamed` and `reusableFiles`. SDB uses them internally, so leave them out.

## Engine plugins

An engine writes the files of the index, and reads them in the app to search. `exact()` and `query()` are functions of the Parquet engine.

The engine and SDB each do part of the work.

| The engine | SDB |
|---|---|
| Writes and reads the files | Decides the column types of the source data |
| Decides the file format and how files are split | Checks that the number and size of files are within the limits |
| Decides the search settings | Creates the code that the app uses |

The type of an engine is `EnginePlugin` from `static-db-builder/plugin`. It has a `name` and these functions.

| Function | Description |
|---|---|
| `compile(input)` | Receives the columns and settings of the tables, and returns how to write and read the files, and the code for the app |
| `validate(settings)` | Finds mistakes in the settings before the source data is read. Optional |
| `alternatives(input)` | Returns other settings for `sdb optimize` to try. Optional |

The search functions that users write in the config return an object with your engine in `plugin`.

Read the example first. The fields are explained after it.

### Example

This engine stores the number of rows of a table in a text file, and reads it in the app. It has two files, so that the code for the build does not go into the app.

The first file is for the app.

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

The second file is for the config. `write()` writes the file of the index, and `compile()` creates the code that calls the first file.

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

In the config, you can write it next to other searches.

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/parquet"
import { count } from "./count.ts"

indexes: { items: { byId: exact("id"), total: count() } }
```

```ts
await db.items.total() // 2
```

Paths in `use()` start from the folder of `sdb.generated.ts`. Paths in `callOf()` start from the folder of the config file. For an engine that you publish to npm, write the package name in both.

### Change the file format

When you make a change that earlier indexes do not work with, raise the number, as in `separate("count", 2)`. The app shows an error when it opens an index with a different number.

### Keep the files within the limits

`write` receives these values in `limits`: the largest size of a file, the largest amount for one read, the number of files you can use, and whether the place can serve part of a file. If the total is over the limit of the place, the build stops. Parquet tables are written last, and are split to fit the files that are left.

### Read part of a file

`bind` receives `files(path)`, which reads a whole file. When the app can read part of a file, it also receives `range(path, offset, length)`. Both are counted in `onRead` and when you [check search results](../guides/check.md).

### Support check

The searches in `check` run in Node.js. If your engine uses a library for browsers, make it work in Node.js too. In Node.js, `baseURL` is not passed.

### Complete column names in the config

To complete column names when users write the config, declare the search function like this:

- Make the type parameter `<K extends string>`
- Give the column argument the type `NoInfer<K>`
- Give the result the type `SearchSetting<K>`

### Show code in sdb benchmark

If the result of the search function has `code: callOf("module", "function", args)`, `sdb benchmark` shows the code to write in the config. Without it, `sdb benchmark` tells the user to copy the code from the benchmark file.

### Support sdb optimize

Return a list of settings to try from `alternatives`. It receives every search in the config, what your build returned as `details`, and the limits of the place.

| Field | Description |
|---|---|
| `name` | Name of the setting |
| `about` | One line on its advantages and disadvantages |
| `searches` | The searches to replace |
| `of` | The search that the setting is for, as in `"indexes.items.byId"`. Settings for the same search are not combined |
| `sameFiles` | `true` when the contents of the files do not change, and only the way of reading does. SDB then measures without a build |

Return only settings that give the same search results. SDB drops a setting if any result is different.

You can also suggest your engine in place of a search of another engine. Look at `returns` in the result of the search function to decide whether you can give the same results. `returns` is text that says what the search returns, such as `"exact:id"`. Searches with the same `returns` must return the same rows for the same input. If you add `returns` to your own search, other engines can suggest a replacement for it.


### Fields

`compile(input)` receives:

| Field | Description |
|---|---|
| `tables` | The searches of your plugin by table, each as `{ schema, searches }`. `schema` has the type of every column, as in `{ id: { kind: "integer", nullable: false } }` |
| `queries` | The searches of your plugin in `queries` of the config |
| `use(module, name)` | Adds an import of `name` to `sdb.generated.ts`, and returns the name to write in the code. If another engine uses the same name, you get a different one, such as `exact2` |
| `reference(table, column)` | Returns the code for a table, or for one of its columns if you pass `column` |

It returns:

| Field | Description |
|---|---|
| `indexes` | A `SeparateIndex` for each table |
| `queries` | The searches in `queries`. For each name, write `engine` and `client()`, which returns the search. You need your own [`Engine`](#engine-and-enginebuilder). Optional |
| `code` | The code that creates `indexes` and `queries`, as `{ indexes, queries }` |
| `rules` | Numbers of the rules that affect search results, as in `{ japanese: 1 }`. When you change a number, the build stops until the user runs `sdb build --update`. Optional |
| `builder` | An [`EngineBuilder`](#engine-and-enginebuilder). Without it, SDB calls `write()` of each `SeparateIndex` |

A `SeparateIndex` has:

| Field | Description |
|---|---|
| `engine` | The result of `separate()` |
| `logical` | The column types of the table. In the code for the app, get them with `logicalOf(table)` from `static-db-builder/plugin` |
| `contract` | Settings that change the contents of the files, as values that JSON can hold. If the settings of the app are different, it shows an error without reading the files. Optional |
| `write({ db, rows, out, limits })` | Reads the rows of the table `rows` with the DuckDB connection `db`, and writes at least one file to the folder `out`. File names can have ASCII letters, digits, `_`, `.`, and `-`. If it returns an object, it goes into the manifest |
| `bind({ files, range, baseURL, remember, layout, name, shared })` | Returns an object with the names and functions of the searches. `layout` is what `write()` returned. To keep a value after reading it once, use `remember(key, load)`. `load` is called once for each client, or once for each version if the app passes [`memory`](client.md#reuse-a-version-between-requests). `name` is the name of the table. `shared` is a `Map` that the tables of the engine share for as long as the client |
| `verify(published, next)` | Before a [comparison with an index you choose](../guides/check.md#compare-with-an-index-that-you-choose), receives what `write()` returned for the two indexes. Throw if they cannot be compared. Optional |

### Engine and EngineBuilder

Write these two to put several tables in the same files, or to make searches for `queries` of the config. Most engines do not need them.

`Engine` runs in the app. Write it in `engine` of each `SeparateIndex`, in place of the result of `separate()`.

| Field | Description |
|---|---|
| `name`, `format` | Name of the engine, in lowercase ASCII letters, digits, and `-`, and the number of the file format |
| `open(indexes, context, queries)` | Opens all searches of the engine at once, and returns them as `{ indexes, queries }` |

The type of `context` is `OpenContext`. Its `files`, `range`, `baseURL`, and `remember` are the same as in `bind()`. Paths start from the folder of the engine. It also has:

| Field | Description |
|---|---|
| `destination` | Host and folder of the index |
| `metadata` | A promise of what `metadata()` returned in the build |
| `ready` | Whether `metadata` is available without a request |
| `preload` | A `Set` of the names that the build returned as `preload`. `undefined` when the client did not read them |
| `shared` | Whether the app passed `memory` |

`EngineBuilder` runs in the build. Write it in `builder` of the result of `compile()`.

| Field | Description |
|---|---|
| `start(setup)` | Receives `db`, `destination`, `version`, `limits`, and `sourceBytes`, and returns a function that writes the files. SDB may call that function twice, to check that the results are the same |
| `adjustsFiles` | `true` if the engine splits its files to fit the number that is left. It then writes after the other engines. Optional |
| `verify(metadata, destination, candidate)` | Throws when the settings do not match an existing index. Optional |
| `startup(metadata, destination)` | Returns the paths of the files that the app reads before the first search, or `null` if there are none. A comparison with the previous index includes them in the amount read. Optional |
| `compare(before, after, sentinels, growth)` | Changes the conditions of a comparison with the previous index. Used when there is only one engine. Return `false` to use the default conditions. Optional |

The function from `start()` receives a `WriteContext`:

| Field | Description |
|---|---|
| `out` | Folder for the files of the engine |
| `temp` | Folder for work files. SDB deletes it after the build |
| `rows(table)` | Returns the name of the table to write after `FROM` in SQL |
| `copied` | Tables that SDB has already copied. You do not need to copy them again |
| `usedFiles` | Number of files already used within `limits.maxFiles` |
| `verify` | Whether to check every row you wrote |

The function returns an object of type `Written`. Everything except `metadata` is optional.

| Field | Description |
|---|---|
| `metadata()` | Returns the object to put in the manifest. Called after `inspect` has seen every file |
| `inspect(path, data)` | Checks a file and returns the name of the group to count it in |
| `expected` | Files that `inspect` does not check. Write the size in bytes for each path |
| `count` | Number of files written |
| `preload` | Names to pass to `open()` as `preload` |
| `constrained` | Tables with fewer files than planned because of the limit. If you write `{ requested, planned }`, the build shows a warning |
| `details`, `checked` | Objects to add to the result of the build |
| `verifyMs` | Time it took to check the rows, in milliseconds |

## Host plugins

Write an object of type `HostPlugin` in `host` of the config. The type is in `static-db-builder/config`.

| Field | Description |
|---|---|
| `delivery`, `maxFiles`, `maxFile`, `range` | Required. See [Limits](hosts.md#limits) |
| `reserveFiles` | Of `maxFiles`, the number to leave for other files of the site. Optional |
| `directory` | Folder on your machine where the build writes the index. Optional. The default is `./public/sdb`, or `./.sdb/build/data` when `delivery` is `"versioned"` |
| `storage(use)` | Returns functions that read, write, list, and delete files. You need it for `sdb deploy`, `sdb versions`, and `from` in the app. In the app, `use` is `"search"`. Then make the timeout of reads shorter than in a deploy, so that a search does not wait long |

`storage()` returns an object of type `Storage`. Paths start from the folder of the index and are separated by `/`.

| Function | Description |
|---|---|
| `read(path, range)` | Returns `{ data, etag }`. `data` is an `ArrayBuffer`. If there is no such file, return `null`. If you receive `range` (`{ offset, length }`), return only that part |
| `write(path, data, { type, cache, expected })` | Writes the file and returns `true`. `type` is the value of `Content-Type`, and `cache` that of `Cache-Control`. If the condition in `expected` is not met, write nothing and return `false` |
| `list(prefix)` | Returns every file under the folder `prefix`, as `{ path, bytes }[]` |
| `remove(path)` | Deletes the file. Does nothing if there is no such file |

`expected` is a condition that keeps two deploys at the same time from overwriting each other.

- An ETag: write only if the file still has the same ETag.
- `null`: write only if there is no file.
- Not passed: always write.

Compare the ETag and write in one operation, with the conditional writes of the storage. If you read the ETag first and write later, you may overwrite what another deploy wrote in between.
