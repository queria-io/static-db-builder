---
description: How SDB is put together, and what it does and does not cover.
sidebar:
  order: 7
---

# SDB design

Read this document when you add or change features and settings of SDB. To learn how to use SDB, see [Getting started](getting-started.md).

## Purpose

With a static database, an app searches by reading files directly, without a database server. SDB aims to let you build, optimize, and deploy many kinds of static databases with one config.

To make a static database yourself, you split the source data into files that fit the search, and write code that reads only the files the app needs. When you change how the files are split, you have to change the code of both the build and the app. If new code reads old files, the results are wrong.

SDB creates both the index and the code for the app from one config. It checks the search results before it replaces the data, and keeps the previous index if there is a problem.

## Terms

SDB reads tables from a `source`, builds the index with an `engine`, and puts it on a `host`. The app reads the files on the `host`.

![How source, indexes, and host in the config relate to the files created by the build, the host, and the app](structure.png)

This example uses two engines, Parquet and Pagefind.

```ts
import { csv } from "static-db-builder/source/csv"
import { exact } from "static-db-builder/engine/parquet"
import { pagefind } from "static-db-builder/engine/pagefind"
import { r2 } from "static-db-builder/host/r2"

export default {
  source: csv("./items.csv"), // where to read from
  indexes: {
    // creates the indexes byId and search for the table items
    items: {
      byId: exact("id"),
      search: pagefind({ fields: ["title"], select: ["id", "title"], language: "en" }),
    },
  },
  host: r2({ accountId: "<account ID>", bucket: "my-search" }), // where to put it
}
```

This config creates the following files.

![How source, indexes, and host in the config relate to the local files, the files on R2, and the app](config-and-files.png)

The diagrams are drawn from [structure.drawio](structure.drawio) and [config-and-files.drawio](config-and-files.drawio).

| Term | Meaning | Where you see it |
|---|---|---|
| Source | Plugin that reads the source data and fixes its version | `source` in the config |
| Table | One table of the source data. Column types come from the source data | First level of `indexes`, `db.items` |
| Index | A way to search a table, with a name. Includes ones that return every row, such as `all()` | Second level of `indexes`, `db.items.byId()` |
| Engine | Plugin that writes the files of an index and reads them in the app. One engine can create several kinds of indexes | `static-db-builder/engine/…` |
| Host | Plugin for the place where the index goes. It has the limits on the number and size of files, and the way to upload | `host` in the config |
| Core | The part that combines the plugins, runs the checks, and switches versions | `src/core/` |
| Manifest | File with the version of the index, the engines used, and information for each engine | `manifest.json` |
| Generated code | Column types and the list of indexes. The app imports it | `sdb.generated.ts` |
| Contract | What an app needs to read an index: the column types, the search settings, and the format numbers. A number calculated from them is used in file names | Generated code, `current/<contract number>.json` |
| Client | The part in the app that reads only the files it needs | `createClient()` |

Note the following:

- Parquet is both a source and an engine. `source/parquet` reads source data in Parquet, and `engine/parquet` creates the index in Parquet. You can also read CSV and build the index with the Parquet engine.
- An engine of SDB is different from a SQL engine such as DuckDB.
- `manifest.json` is a format of SDB. It is not compatible with an Iceberg manifest.
- To deploy the index with your app, use `local()` in `host` and write a folder. For cloud storage, SDB creates the index in `.sdb/build` before it uploads it.

## Design priorities

When goals compete, use this order to decide.

1. Return correct results. For a given version and query, preserve the matching rows, their multiplicities and any promised order. Never mix versions.
2. Return results quickly. Measure the time users wait for the first search and for later searches separately.
3. Transfer less to the client. Count bytes and requests, including initialization.
4. Keep the system simple. Keep configuration, client logic and recovery procedures easy to understand.
5. Make builds and distribution fast and inexpensive. Measure build time, compute, writes and bytes uploaded.

Correctness is required. A saving on the build or upload alone does not justify a default that adds work to every reader. First measure the cost of real updates. Look for ways to skip rebuilding or sending unchanged files while preserving how clients search. Compare the cost paid once per update separately from the cost paid on each search.

## Criteria

1. Do not add file formats of our own. Store data in existing formats such as Parquet. Our own formats are only `manifest.json` and its helper files, the JSON that names the version in use (such as `current.json`), and the JSON that holds the rows of the results. The exception is the experimental `engine/sstable`, which we made to write fewer times to hosts such as R2
2. Do not rebuild what existing open source already does
3. Simple things need only a short config
4. What the config cannot do can be added with plugins
5. Keep processing and terms for one app or one language out of the core
6. Find mistakes in the build where possible. Errors say what is wrong and what to do next
7. Users decide settings that change the search results. SDB decides by itself only values that do not change them

We also expect AI agents to write configs. A value that you can decide only by measuring is not a required setting, and has a default.

## Scope

SDB creates and serves indexes for search, and returns the data that matches the conditions.

| Use | Handled by |
|---|---|
| Table search (exact, prefix, substring, similar strings) | `engine/parquet` |
| Exact search with a small number of files (experimental) | `engine/sstable` |
| Search by location (areas that contain a point) | `engine/parquet` |
| Reading all rows of a small table to filter or aggregate with conditions or SQL | `all()`, `query()`, and `sql()` of `engine/parquet` |
| Finding articles, most relevant first | `engine/pagefind` |
| Reading tiles, such as map tiles, by position | `engine/pmtiles` |
| Following the connections of a graph a few steps (see [Graph traversal](guides/graph.md)) | `exact()` and `many()` of `engine/sstable` or `engine/parquet` |
| Vector search (experimental) | `engine/vector`. Hybrid search, which combines it with word search, is in scope but does not exist yet |
| SQL analysis of large tables | Not covered now. Read Parquet or Iceberg tables with a tool such as DuckDB. If SDB covers it, it will be as an engine |
| Drawing maps | Out of scope. Use map tiles and a map rendering library |
| Finding routes on roads or your own paths | `engine/pmtiles` serves the tiles, and [Routes](https://github.com/queria-io/routes) reads them to compute routes |
| Aggregation that uses search results | Out of scope. Do this in the app or with another library |

- To serve tables as they are and read them with SQL, use a table format such as Iceberg. SDB mainly creates indexes that the source tables do not have, such as a dictionary of terms or areas split by grid cell.
- Tables for SQL analysis can be added as an engine. The candidates are Frozen DuckLake, which needs only one catalog file and Parquet files, and Iceberg, which many data platforms can read. We will build it when there is a specific need for analysis inside an app.
- To share data with other people, with versions and descriptions, use a tool such as FDL. SDB creates files for your own app.
- We add an engine in one of these cases:
  - There is a use that the current engines cannot cover
  - We measured that, for the same use, the results are more correct or less is read

### Coverage by static database pattern

Static databases can be divided into eight patterns by what you use to find the data. SDB aims to let every pattern be added as a plugin. We build the ones with a specific need first, and use existing formats and libraries where there are any.

| Pattern | Find by | What you can do now | What you cannot do yet |
|---|---|---|---|
| Key-value | ID or key | `exact()`. An engine that reads one file is experimental | Nothing |
| Full-text search | Words in text | `pagefind()`. For short text such as names, `contains()` and `inverted()` | Nothing |
| Table | Column values and conditions | `query()` and `sql()` for small tables | Filtering and aggregating large tables with any condition |
| Spatial | Position or area | `covers()` for areas that contain a point | Finding features that overlap a given area |
| Graph | Connections between things | Search a table of connections with `exact()`, and follow them several steps with `many()`. For routes and reachable areas, Routes reads tiles served by `pmtiles()` | Nothing |
| Database file | SQL that the app writes | `sqlite()` puts a table in a SQLite file and reads only the parts it needs (experimental). `sql()` can join small tables | SQL that uses several tables in one file |
| Vector | Similar meaning or appearance | `nearest()` compares the input with every vector (experimental) | An index that reads only some of the vectors, for tables too large to compare in full |
| Array | Coordinates such as time, latitude, and longitude | `grid()` creates a Zarr array with one cell for each row of the table, and reads a range of it (experimental) | A source for data that is already an array |

An engine can write files in any format, so every pattern can be added with the current design. There are two limits:

- Only some hosts can serve part of a file. For Workers static assets, an engine splits data into files of at most 25 MiB and reads whole files.
- Reading data that is already an array needs a change in the core, because a source must return tables with rows and columns.

One table can have searches from different engines. Indexes from the same build are switched together, so they always have the same version of the data. The app merges the results of several searches into one ranking.

#### Routes and reachable areas

[Routes](https://github.com/queria-io/routes) finds routes and reachable areas. It is a library that divides a network, such as roads, into tiles and reads only the tiles that a search needs.

| Routes | SDB |
|---|---|
| Format of the contents of tiles, making tiles, and the search | Placing tiles, versions, deploys, checks, and benchmarks |

- Between the two, we use PMTiles, an existing format. `engine/pmtiles` has nothing specific to routes, and you can also use it for tiles of maps or elevation.
- Write the format of the tiles in `metadata` of `pmtiles()`. The build stops when a file has another format, and an app does not open an index built with another one.
- Paths inside buildings, in warehouses, and on game maps work in the same way. Routes makes PMTiles from a table of points and a table of the connections between them. For roads, these two tables come from OpenStreetMap data.
- Every read goes through the client, so the amount read and the round trips can be counted. Farther points take more round trips. Set how far to search in Routes.
- Check routes with `check.expect`. A comparison with the previous index stops if even one search takes more round trips, so it may stop just because a road was added. An engine can have its own conditions (`compare`), but they are used only when it is the only engine.

## How search works

The place that holds the files cannot compute anything. The app searches in these steps:

1. Find which files have the answer. The Parquet engine uses the information in the manifest, and Pagefind uses its own index
2. Read only those files, or parts of them
3. Filter by the remaining conditions

The wait mostly depends on the number of round trips and the amount read. When one read has to wait for another to finish, there are more round trips.

In the Parquet engine, searches differ in what the key is, and in how keys are split into files.

| Search | Key | How files are split |
|---|---|---|
| Exact | Column value | By hash |
| Prefix | Column value | Sorted, and then split. The manifest has the first and last value of each file |
| Substring and similar strings | Terms made from the column value | By hash of the term |
| Areas that contain a point | Numbers of the grid cells that the area overlaps | By hash of the cell number. The shape is also split by cell, and after reading, the client checks whether the point is inside |

Text is hashed with the [bucket transform of Iceberg](https://iceberg.apache.org/spec/#bucket-transform-details).

## Overall flow

```text
sdb.config.ts
  → read the source data and decide the column types
  → engines write the indexes
  → check the host limits, column types, and search results
  → switch the index and the generated code (keep the previous ones on failure)

app → src/sdb.generated.ts → manifest.json → the files needed
(with cloud storage, current/<contract number>.json is read before manifest.json)
```

- Users write only `sdb.config.ts`. The app imports only the generated code, so the location of the source data and the libraries for the build do not go into the app.
- The generated code has the column types and the list of searches. How files are split is in `manifest.json`. When you update the data, the generated code does not change if the search settings and column types are the same.
- If the column types of the source data are different from before, the build stops. To use the new types, run `sdb build --update`.
- An engine can put a number on rules that affect the search results. When the number changes, the build also stops until you run it with `--update`.
- If the contract is different from the one in the generated code, `sdb deploy` stops. Otherwise, nobody would notice that the deployed app keeps reading old data. After `sdb build` creates the generated code again, you can deploy.
- The next build reads the column types, the numbers of the rules, and the contract from one line of JSON in a comment of the generated code. You can format the code itself with a formatter.
- You decide which searches to use before the build, and pass the conditions as values when you call them. This is why SDB can split the files to fit the searches.

## What the core and the plugins each do

| Part | Decides | Does not deal with |
|---|---|---|
| Core | Column types, checks of the number and size of files, code generation, measuring the amount read, switching versions | File formats, text normalization, how text is split, SQL |
| Source | Getting the source data and fixing its version | How indexes are built, the host |
| Engine | The meaning and settings of searches, file formats and how files are split, reading in the app | How to get the source data |
| Host | Limits on the number and size of files, whether part of a file can be read, reading and writing files | Kinds of searches, which version to use |

Users choose the kind of search. The engine decides the file format, so there is no setting for it.

### How engines are divided

- There is one engine for each thing that decides how to build and search an index. Its name is the kind of index. Pagefind decides this in `engine/pagefind`, and SDB does in `engine/parquet`. hyparquet, which `engine/parquet` uses, is a library that reads Parquet files and has no search.
- All searches that SDB implements itself go in `engine/parquet`. They can use DuckDB to write and check files, and share the code that reads them in the app.
- When a library with its own index suits a search better, it becomes a separate engine.

### Two engines for exact search

`engine/sstable` sorts the rows by key, compresses every 128 KiB or so, and writes them to one file. It writes fewer times than `exact()` of `engine/parquet`, which splits files by key.

| Table | Engine to use |
|---|---|
| On a host such as R2, and updated often | `engine/sstable` |
| Rarely updated | `engine/parquet` |
| The first search must be fast | `engine/parquet` |
| In Workers static assets | `engine/parquet` |

We compared them by looking up single rows by a text key in a table of 5.83 million rows (2026-12-24, on Cloudflare Workers and R2 in Tokyo). The times were measured inside the Worker.

| | `exact()` of `engine/parquet` | `exact()` of `engine/sstable` |
|---|---|---|
| Files and total size | 32,769, 658.5 MB | 3, 328.5 MB |
| Writes to R2 for one update | 32,771 | 11 |
| Time per lookup, one after another (median, 95th percentile) | 31 ms, 53 ms | 26 ms, 56 ms |
| Bytes read per lookup, one after another (median) | 20.2 KB | 21.7 KB |
| Time of the first lookup after a Worker starts (median, 95th percentile) | 126 ms, 163 ms | 188 ms, 269 ms |
| Bytes read and CPU time of the first lookup | 22.9 KB, 28.5 ms | 127 KB, 59 ms |

- For each engine, we ran 1,047 lookups one after another, and measured the first lookup 24 times. We did not measure many searches at the same time.
- When looking up one row after another, both read from R2 once for each row. Every returned row matched the source table.
- `engine/sstable` is experimental because its file format is not final.

### Searching text

- `contains()` and `inverted()` of `engine/parquet` split text into 2 or 3 characters. They do not use morphological analysis. Names and addresses have many words that are not in dictionaries, and a wrong split would make them impossible to find.
- Search Japanese articles with `engine/pagefind`. To search by reading or tag, add those columns to the source data.
- If there is a need to filter text in tables and sort it by custom scores, we will add a way of splitting to `tokenize`.
- With `inverted()`, the engine finds terms, and the rows that match the terms. Which terms to use and how to score depend on the use, so you write them in the app.
- `contains()` returns the rows that contain a string. There is only one correct result, so the engine provides it.
- A search that returns only the top results filters first, and then reduces the number. In the other order, it might not return results that match the conditions.
- The meaning of ranks and scores is different in each engine. The core does not compare scores of different engines.

### Processing for a language

- Processing for a language is a part that you pass to the settings of an engine. Engines split text and store it in the index in different ways, so each engine has its own parts.
- Text normalization runs in both the build and the search. Both use the same function, so that they give the same result.
- Processing that uses a dictionary runs only in the build, so that the dictionary does not go into the app.

### Presets

A `preset` combines `source` and `engine` plugins, and returns part of the config. Write it in `plugins` to add settings that are not in `sdb.config.ts`. We made it so that you can start by putting data in a folder.

- Values that the user wrote come first. Settings such as `indexes` are replaced table by table.
- If two plugins return the same setting, it is an error. If the result depended on the order, users could not tell which one was used.
- `dataFolder()` reads every table in a folder and adds `query()`. `query()` reads all rows of a table, so for large files the build stops and asks you to write searches. Write where to put the index in `host`.

### Source code

| Folder | Contents |
|---|---|
| `src/core/` | The core |
| `src/cli/` | Commands |
| `src/plugins/<kind>/<name>/` | Plugins. Users import `static-db-builder/<kind>/<name>`. Processing for a language is also in the folder of the plugin that uses it |
| `src/plugins/source/files/` | Copying of local files, shared by the CSV and Parquet sources |
| `src/preset/` | Presets |
| Top level of `src/` | Public entry points, which combine the core with the included plugins, and `project.ts`, which chooses the default host |

- `source`, `engine`, and `host` plugins import only the core. They do not use the internals of other plugins. The core does not import these plugins. A `preset` imports the plugins it combines. `test/source-layout.test.mjs` checks this.
- Only the code of the plugins used in the config goes into the app. For this, files other than those in `sideEffects` of `package.json` must not run anything when they are imported.
- In checks, every plugin reads files with functions from the core, so that the amount read and the round trips are counted in the same way. In the browser, some libraries, such as Pagefind, fetch files themselves.

## Values SDB decides and settings

SDB calculates how to split files from the size of the source data and the limits of the host. The build does not try candidates. The same source data always gives the same index.

If the result does not suit a table, you can change how files are split and compressed in the config. The same checks still run.

When you change the kind of search or its settings, the search results may change. The user compares the results and the amount read, and decides which search to use. The build never changes the kind of search.

The calculation in the build does not consider how the app uses the index. To fit the index to its use, run `sdb optimize`.

## How optimization works

| Command | What it compares |
|---|---|
| `sdb benchmark` | Candidates that the user wrote |
| `sdb optimize` | Candidates that SDB made, which do not change the search results |

Both only suggest changes to the config. The user decides whether to use them.

`sdb optimize` chooses candidates like this:

- The user writes the operations of the app, such as "open by ID" and "find by name", and how often each one is used. One operation may use several searches, and several searches may use one index, so SDB compares operations and not searches. Some files, such as the file list of a prefix search, are read first by every client. How often the operations are used decides whether that is worth it.
- The user also writes how often the index is updated and what the host charges. Whether to have thousands of small files or one large file depends on the number of writes in a month and their price.
- SDB confirms that the search results are the same, and compares these values: the estimated response time (an estimate of the wait for the network plus the measured time of the search code), the amount read, the round trips, the size, the number of files, the reads and writes in a month, and the cost.
- SDB actually builds every candidate, and measures it in the same way as `sdb benchmark`. The amount and number of reads are the same every time you measure. To estimate them, we would need a formula for each file format.
- Engines return candidates from `alternatives`. The core measures them all in the same way, without knowing what the settings mean.
- A search of another engine can also be a candidate. A search setting can have `returns`, which says what it returns. Searches with the same `returns` return the same rows. Now, `exact()` of `engine/parquet` and of `engine/sstable` are candidates for each other.
- SDB starts from the current settings, takes the best candidate as the next starting point, and repeats this up to three times. It also measures a candidate that combines the best change of each search, because the searches share the limit on the number of files. Every candidate needs a build, so SDB does not try every combination.
- The kind of search and how to split text are decided first. SDB compares how files are split only for those searches. It does not choose the kind of search, because that changes the search results.

In our measurements so far, changing only the number of files has rarely made things much better. The build already uses as many files as the limit allows, and the wait depends more on round trips than on the amount read. We saw large differences in two cases: when every client reads a file for a search that is rarely used, and when an index is updated often in a place that charges for writes.

What it cannot do yet:

- Estimate the difference between the first read of a file and later ones. In some places, the first read is more than 100 times slower. Files that are read often are faster than the estimate. This needs how often each file is read, which depends on the number of searches and files.
- Measure a client that stays in use, such as in a browser. All values now are for the first search of a new client.
- Skip candidates without building them. If engines said which values a candidate can improve, the core could skip the ones that do not matter.
- Try other ways of reading in the app. Now there is only `access.readAhead` of `inverted()`. It reads the rows together with the dictionary of terms, which helps apps that usually search after calling `terms()`.
- Create the results of common searches in the build. For now, make a table with the input as the key yourself, and search it with `exact()`. To do this automatically, operations must be written in a form that the build can run. Now they are code of the app.

How to check that the results are correct depends on what you choose, so that users can compare even without preparing the correct answers.

| What you choose | How to check the results |
|---|---|
| How files are split, and compression | Check that the results are the same as with the current settings |
| Searches with one correct result, such as exact, substring, and areas that contain a point | Compare with the result of going through all the source data |
| Searches that people judge, such as similar strings, the order of articles, and vector search | Show only the searches whose results are different from the current settings, and let the user choose the better one. The chosen results are used as correct answers from then on |

- For a search that reads only some of the candidates, such as vector search, measure how many results it misses against a comparison with everything. People decide whether the results are useful.
- If there is no list of search inputs, SDB makes one from the values of the source data. It is different from what people really search for, so it is not used to judge the order of results.
- `sdb optimize` now covers only the first row. Next, we will cover the second row, which does not need people to judge. In `sdb benchmark`, a search without a correct answer is not counted as correct, and only the amount read and the results are shown.

## Deploy

SDB puts the files of the index on the host, and switches the version that the app reads. It does not deploy the app or create buckets.

A `host` plugin only reads, writes, lists, and deletes files. The core decides the order, the checks, and the switch, so the steps are the same for every host.

1. Build and check the index, and compare its searches with the version in use
2. Upload the files that are not there yet to the folder of the new version (`builds/<content hash>/`)
3. Check the number and size of the files, and run the searches in `check` on the uploaded files
4. Write the record of the version (`versions/<contract number>/<content hash>.json`). A version without a record is treated as an upload that stopped halfway
5. Rewrite the file that names the version in use (`current/<contract number>.json`)

`sdb versions upload` runs steps 2 to 4, and `sdb versions deploy` runs step 5. Going back to an earlier version runs only step 5.

### Version in use

- There is one version in use for each contract. When you change a search, the contract number changes, and SDB writes another file. Deployed apps keep reading the previous index. If there were only one version in use for everything, changing a search would switch deployed apps to an index they cannot read.
- Changes to the comments or the format of the generated code do not change the contract number.
- Step 5 writes only if the file has not changed since SDB looked at it before reading the source data. This keeps a deploy that took a long time from overwriting a later deploy with newer data.
- This file has a list of versions and percentages. Now one version has 100, and a client reports an error for anything else. To divide users among several versions, we will change the format number, so that apps with an earlier SDB can keep using a file they can read.

### Comparison with the version in use

- SDB compares the number of reads, the amount read, and the round trips. New data changes the search results, so different results alone do not stop the deploy.
- Over a limit, SDB skips only step 5. The upload is done, so you can look at the difference and then switch without building again.
- Only versions with the same contract are compared, because the same settings must read both.
- The result of the comparison is not saved. You can search both versions again at any time, and the search inputs may include something you do not want to publish.

### Reading on a server

- On a server, call `createClient()` for each request. The clients share what they read in the `Map` that you pass as `memory`.
- The version in use is also kept in `memory`, and checked again at an interval. The first request after the interval waits for the check. The other requests use the version in `memory`.
- If the check fails, the version in `memory` stays in use. Even when the host has a problem, you can search with the files that were already read.
- In Cloudflare Workers, a request cannot wait for a read that another request started. For this reason, only finished reads are shared.

### Hosts

- Write both local folders and cloud storage in `host`. For a folder on a server, use `versioned` of `local()`. It switches in the same steps as storage. To send files to another server, use a tool such as rsync.
- The host must be able to write a file only if it has not changed since it was read. S3 and R2 use `If-Match`, and Google Cloud Storage uses the generation number. SDB does not support services without this, because deploys at the same time would overwrite each other.
- Workers static assets do not use `sdb deploy`. The index is deployed with the app, and Cloudflare also does the switch.
- Credentials are read from environment variables. To keep dependencies few, SDB does not use the SDKs of the clouds. You sign in with a CLI or in CI, and SDB receives temporary credentials.
- SDB does not create or configure a CDN. The services are different in each cloud, and the setup also depends on the app. Each version has its own path, and only the file that names the version in use is `no-cache`, so you can switch versions without touching the CDN.

### Old versions

- A deploy does not delete old versions. They are used to go back and to compare.
- `sdb versions prune` deletes them, but never a version in use. Before it deletes any file, it marks the records of all the versions to delete, so that nobody switches to a version with missing files.

## Checks

- Every build checks the limits on the number and size of files, the column types, and the files it wrote.
- Users write the search results they expect in `check.expect`. With `check.compare`, SDB compares the search results and the amount read with the previous index.
- A name that `check` does not know is an error. If it were ignored, fewer checks would run than the user expects.
- The tests of SDB check that SDB splits files correctly. User builds do not check every row.

## Out of scope

- Writes and updates that replace a database running on a server
- SQL analysis of large tables (not covered now). `sql()` works only on tables with `query()` or `all()`
- Normalization specific to a business, scoring candidates, and ranking. Do these in the app
- Aggregation of the data you find, and drawing maps
- Collecting the search logs of users. Pass a list of search inputs and correct answers to checks and benchmarks
- Deploying the app
