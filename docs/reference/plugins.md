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
- For `indexes`, `queries`, `select`, and `tables`, both rules apply to each entry. For example, two plugins can set searches for different tables in `indexes`.
- To choose `indexes` by looking at the source data, return a function as `indexes`. `sdb versions list` and `sdb versions deploy` do not call it, so you can go back to an earlier version without the source data.

## Source plugins

To read data in another format, implement `SourcePlugin` from `static-db-builder/build`. `snapshot` is called once per build and returns tables, fixed to one version, that can be read on the same connection. Your source has to apply deletes and column renames. It returns SQL, so only use plugins you trust.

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
- `alternatives` receives every search in the config, what your builder returned as `details` for the settings it starts from, the layout settings under `tables`, and the limits of the host. Each alternative has a `name`, one line in `about` on what it trades, and the `searches` to replace or the `tables` settings to add. Set `of` to the search it belongs to, such as `"indexes.items.byId"`, so that alternatives of one search are not combined with each other. Set `sameFiles: true` when the index files stay byte for byte the same and only the client reads them differently, such as a setting under `access`. SDB then measures the alternative on the files it already built, without another build. SDB drops an alternative when any result differs, so offer only settings that keep the results.
- To let another engine stand in for a search, add `returns` to the result of the function in the config. It is a text that names what the search returns, such as `"exact:id"`. Two settings with the same text must return the same rows for the same call. `alternatives` of every engine sees the settings of all engines, and can offer its own search for one with a `returns` it covers.
- To complete column names in the config, declare the search function with `<K extends string>`, type the column argument as `NoInfer<K>`, and return `SearchSetting<K>`.
- Searches in `check` run in Node.js. If your engine uses a browser library, also provide a way to run it in Node.js when `baseURL` is not passed.
- Files go in `<engine name>/<table>/` inside the index folder. `engines` in `manifest.json` records the format number and the plugin's own information under the name of each engine.
- To lay out the files of several tables together, implement `Engine` and `EngineBuilder`. The Parquet engine works this way.

One table can have searches from different engines.

```ts
indexes: { articles: { byId: exact("id"), search: pagefind({ /* … */ }) } }
```

## Host plugins

To use another place, write an object of type `HostPlugin` in `host`. The type is exported from `static-db-builder/config`.

| Field | Description |
|---|---|
| `delivery`, `maxFiles`, `maxFile`, `range`, `latencyMs` | Required. See [Limits](hosts.md#limits) |
| `reserveFiles` | Number of files to leave free within `maxFiles`. Optional |
| `directory` | Folder on your machine where the build writes the index. Optional. The default is `./public/sdb`, or `./.sdb/build/data` when `delivery` is `"versioned"` |
| `storage()` | Returns functions that read, write, list, and delete files at the host. `sdb deploy` and `sdb versions` need it. Without it, SDB only builds the files |
