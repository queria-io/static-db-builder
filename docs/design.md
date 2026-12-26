---
description: How SDB is put together, and what it does and does not cover.
sidebar:
  order: 7
---

# SDB design

These are the criteria for adding or changing features and settings of SDB. To learn how to use it, see [Getting started](getting-started.md).

## Purpose

SDB aims to let you build, optimize, and deploy many kinds of static databases from one config. A static database is a set of files that an app reads and searches directly, without a database server. You pick the file format, such as Parquet or Pagefind, for the job.

To search static files, you have to split the source data into files that fit the search, and the app has to read only the ones it needs. If the build and the app each have their own copy of the splitting rules, you have to change both every time, and old files read by new code give wrong results.

SDB creates both the index and the code for the app from one config. It checks the search results before it replaces the data, and keeps the previous index if there is a problem.

## Terms

SDB reads tables from a `source`, an `engine` builds the index, and the app reads the files placed on a `host`.

![How source, indexes, and host in the config relate to the files created by the build, the host, and the app](structure.png)

The file format depends on the engine, and the core does not know what is inside. This example uses the Parquet and Pagefind engines together.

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

| Term | Meaning | Where the name appears |
|---|---|---|
| Source | Plugin that reads the source data and fixes its version | `source` in the config |
| Table | One table of the source data. Column types come from the source data | First level of `indexes`, `db.items` |
| Index | A named way to look up a table. Includes ones that return rows as they are, such as `all()` | Second level of `indexes`, `db.items.byId()` |
| Engine | Plugin that writes index files and reads them in the app. One engine can create several kinds of indexes | `static-db-builder/engine/…` |
| Host | Plugin that describes the limits and properties of the place that serves the files, and knows how to upload to it | `host` in the config |
| Core | The part that combines the three kinds of plugins, runs checks, and switches versions | `src/core/` |
| Manifest | List of the engines used, the version of the index, and information for each engine. The engine decides what its information contains | `manifest.json` |
| Generated code | Column types and the list of indexes. The app imports it | `sdb.generated.ts` |
| Client | The part in the app that uses the generated code and the manifest to read only the files it needs | `createClient()` |

Easy to confuse:

- Parquet is both a source and an engine. `source/parquet` reads source data in Parquet, and `engine/parquet` writes the index as Parquet. You can read CSV and build the index with the Parquet engine.
- An engine here is not a SQL engine such as DuckDB.
- `manifest.json` is a format of SDB. Its role is similar to an Iceberg manifest, but they are not compatible.
- `host` is where the index goes. If you deploy it with your app, use `local()` with a folder on your machine. For cloud storage, the index is written to `.sdb/build` before it is uploaded.

## Criteria

1. Do not add formats of our own. They are limited to `manifest.json` and its helper files, the JSON that names the version in use (such as `current.json`), and the JSON that holds returned rows. Data is stored in existing formats such as Parquet. The experimental `engine/sstable` is an exception, made to reduce the number of writes to hosts such as R2
2. Do not rebuild what existing open source already does
3. Simple uses need only a simple config
4. Uses that the config does not cover can be handled with plugins
5. Keep processing and terms that serve only a certain app or language out of the core
6. Find mistakes at build time where possible. Errors say what is wrong and what to do next
7. Users set values that change the answer. SDB decides by itself only values that do not change it

We expect AI agents to write configs too. Values that cannot be decided without measuring are not required settings. Rules set their defaults.

## Scope

SDB covers serving indexes rebuilt for search, and returning the data that matches the conditions.

| Use | Handled by |
|---|---|
| Table search (exact, prefix, substring, similar strings) | `engine/parquet` |
| Exact table search with few files (experimental) | `engine/sstable` |
| Search by location (areas that contain a point) | `engine/parquet` |
| Reading all rows of a small table to filter or aggregate with conditions or SQL | `all()`, `query()`, and `sql()` of `engine/parquet` |
| Finding articles by relevance | `engine/pagefind` |
| Reading tiles of any content by position | `engine/pmtiles` |
| Following the links of a graph a few steps (see [Traverse a graph](guide/graph.md)) | `exact()` and `many()` of `engine/sstable` or `engine/parquet` |
| Vector search (experimental) | `engine/vector`. Hybrid search that combines it with word search is in scope and not built yet |
| SQL analysis of large tables | Not covered now. Read Parquet or Iceberg tables with a tool such as DuckDB. If SDB covers it, it will be as an engine |
| Drawing maps | Out of scope. Use map tiles and a map rendering library |
| Finding routes on roads or your own paths | `engine/pmtiles` serves the tiles. [Routes](https://github.com/queria-io/routes) reads them and computes routes |
| Aggregation that uses search results | Out of scope. Do this in the app or with another library |

- Serving tables as they are and reading them with SQL is the job of table formats such as Iceberg. SDB mainly creates indexes that the source tables do not have, such as term dictionaries and areas cut into grid cells.
- Tables for SQL analysis could be added as an engine that writes them from the same config as the search indexes. The candidates are Frozen DuckLake, which needs only one catalog file and Parquet files, and Iceberg, which many data platforms can read. We will not build this until there is a specific need for analysis inside an app.
- To share data with other people, with versions and descriptions, use a tool such as FDL. SDB creates files for your own app.
- We add an engine when the current ones cannot cover a use, or when measurements show that it improves correctness or the amount read for the same use.

### Coverage by static database pattern

If we divide static databases into eight patterns by what you use to find the data, the current coverage is as follows. The design aims to let every pattern be added as a plugin, and we build the ones with a specific need first. Where a pattern has an existing format or library, a plugin uses it instead of rebuilding it.

| Pattern | Find by | Current coverage | Missing |
|---|---|---|---|
| Key-value | ID or key | `exact()`. An engine that reads one file sorted by key is experimental | Nothing |
| Full-text search | Words in text | `pagefind()`. For short text such as names, `contains()` and `inverted()` | Nothing |
| Table | Column values and conditions | `query()` and `sql()` for small tables | Filtering and aggregating large tables with any condition |
| Spatial | Position or area | `covers()` for areas that contain a point | Finding features that overlap a given area |
| Graph | Connections between things | Look up a table of connections with `exact()` to get the neighbors, and `many()` to follow them several steps. For routes and reachable areas, Routes searches a network in tiles served by `pmtiles()` | Nothing |
| Database file | SQL that the app writes | `sqlite()` writes a table to a SQLite file and reads the pages that a query needs (experimental). `sql()` can join small tables | SQL across the tables of one file |
| Vector | Similar meaning or appearance | `nearest()` compares the input with every vector (experimental) | An index that reads part of the vectors, for tables too large to compare in full |
| Array | Coordinates such as time, latitude, and longitude | `grid()` turns a column into a Zarr array, with one cell for each row, and reads the cells in a range (experimental) | A source for data that is already an array |

- Every pattern fits the current contract for engines, because an engine can write files in any format. Only hosts that support byte ranges can serve part of a file. For Workers static assets, an engine splits data into files of at most 25 MiB and reads them one by one. An array is built from a table with one row for each cell. Reading data that is already an array needs a change in the core, because a source must return tables with rows and columns.
- Routes and reachable areas are found by [Routes](https://github.com/queria-io/routes), a library that divides a network into tiles and reads only the ones that a search reaches.
  - Routes handles what the tiles contain, how to make them, and the search. SDB handles placing the tiles, versions, deploys, checks, and benchmarks. The two meet at PMTiles, an existing format, so `engine/pmtiles` has nothing specific to routes and also serves maps or elevation.
  - `metadata` of `pmtiles()` names the format of the tiles. The build stops for archives in another format, and an app does not open tiles that it cannot read.
  - Networks that differ from user to user, such as inside buildings, in warehouses, and on game maps, work the same way. Routes makes PMTiles from a table of points and a table of the connections between them, and SDB serves them. The build of Routes already starts from such tables, which it first makes from OpenStreetMap data.
  - Bytes and round trips are counted even when the next tile depends on what was read, because every read goes through the client. Farther points need more round trips. The limit on how far a search goes is a setting of Routes.
  - The comparison with the previous index stops if any query needs even one more round trip. For routes, adding a road can change that number. Check routes with `check.expect` instead. An engine can have its own criteria (`compare`), but they are used only when it is the only engine.
- To combine patterns, write searches from different engines on one table. Indexes from the same build are switched together, so the data versions never differ between patterns. Merging the results of several searches into one ranking is done in the app.

## How search works

A host cannot compute anything, so every search follows the same steps:

1. Find the files that have the answer. The Parquet engine uses its information in the manifest, and Pagefind uses its own index
2. Read only those files or ranges
3. Filter by the remaining conditions

Waiting time mostly depends on the number of round trips that have to wait for an earlier one, and on the amount read. In the Parquet engine, searches differ in the key made from a row and in how keys are partitioned.

| Search | Key | Partitioning |
|---|---|---|
| Exact | Column value | By hash |
| Prefix | Column value | Sorted and cut. The manifest records the smallest and largest key of each file |
| Substring and similar strings | Terms made from the column value | By hash of the term |
| Areas that contain a point | Numbers of the grid cells that the area overlaps | By hash of the cell number. The shape is cut by cell, and after reading, the client checks whether the point is inside |

Text is hashed with the [Iceberg bucket transform](https://iceberg.apache.org/spec/#bucket-transform-details).

## Overall flow

This is the flow for an ordinary `sdb.config.ts`, which names columns by string.

```text
sdb.config.ts
  → read the source data and decide the column types
  → engines write the indexes
  → check the host limits, column types, and search results
  → switch the index and the generated code (keep the previous ones on failure)

app → src/sdb.generated.ts → manifest.json → the files needed
(with object storage, current/<contract number>.json is read before manifest.json)
```

- Users write only `sdb.config.ts`. The app imports only the generated file, so the location of the source data and the build dependencies stay out of the app.
- The generated code holds the column types and the list of searches. How files are split is written in `manifest.json`, so rebuilding the data does not change the generated code as long as the search settings and column types are the same.
- If the source data does not match the previous types, the build stops. New types are accepted only when the user runs `sdb build --update`.
- `sdb deploy` stops when the contract differs from the one in the generated code, because deployed apps would stay on earlier data without anyone noticing. After `sdb build` writes the new code, it continues.
- The next build reads the types, the rules and the contract from one line of JSON in a comment of the generated code. Formatters can change the code itself.
- An engine can put a version on rules that change answers and record it in the generated code. When that version changes, the build also stops until `--update` is used.
- Search conditions are passed as values in the call. The searches are fixed at build time, so SDB can split the files to match.

## What the core and the plugins each do

| Part | Decides | Does not deal with |
|---|---|---|
| Core | Column types, checks of file count and size, code generation, measuring reads, switching versions | File formats, text normalization, splitting text into terms, SQL |
| Source | Getting the source data and fixing its version | How indexes are built, the host |
| Engine | The meaning and settings of searches, file formats and partitioning, reading in the app | How to get the source data |
| Host | Limits on file count and size, support for byte ranges, reading and writing files | Kinds of searches, which version to use |

- Users choose the kind of search. The engine decides the file format, and there is no setting to choose one at run time.
- Plugins do not depend on the internals of other plugins. One table can have searches from different engines.
- Three kinds of plugins, `source`, `engine`, and `host`, build and read indexes. An engine covers the format of the index files, how they are built, and how the app reads them.
- There is one engine for each thing that decides how indexes are built and searched, and it is named after the kind of index. Pagefind decides this in `engine/pagefind`, and SDB does in `engine/parquet`. hyparquet, which `engine/parquet` uses, is a part that reads Parquet files and has no search of its own.
- All searches that SDB implements itself go in `engine/parquet`. They can use DuckDB to write and check files and share the code that reads them in the app. When a library with its own index works better for a search, it becomes a separate engine.
- `engine/sstable` sorts rows by key, cuts them into blocks of about 128 KiB, compresses each block, and writes them to one file. Compared with `exact()`, which splits files by key, it writes to the host fewer times.
  - We compared the two on Cloudflare Workers and R2 by looking up single rows by a text key in a table of 5.83 million rows (2026-12-24). Times were measured inside the Worker. When looking up one row after another, both read from R2 once per row, and every returned row matched the source table.

    | | `exact()` of `engine/parquet` | `exact()` of `engine/sstable` |
    |---|---|---|
    | Files and total size | 32,769, 658.5 MB | 3, 328.5 MB |
    | Writes to R2 for one update | 32,771 | 11 |
    | Time per lookup, one after another (median, 95th percentile) | 31 ms, 53 ms | 26 ms, 56 ms |
    | Bytes read per lookup, one after another (median) | 20.2 KB | 21.7 KB |
    | Time of the first lookup after a Worker starts (median, 95th percentile) | 126 ms, 163 ms | 188 ms, 269 ms |
    | Bytes read and CPU time of the first lookup | 22.9 KB, 28.5 ms | 127 KB, 59 ms |

  - For each engine, we ran 1,047 lookups one after another and 24 first lookups, all in Tokyo. We did not measure many searches at the same time.
  - `engine/sstable` works well for tables on hosts such as R2 that you update often. Use `exact()` of `engine/parquet` for tables that rarely change, tables where the first lookup must be fast, and tables in Workers static assets.
  - It stays experimental because the format is not final.
- Users import `static-db-builder/<kind>/<name>`, and the source code is in `src/plugins/<kind>/<name>/`. The CSV and Parquet sources copy local files in the same way, so they share `src/plugins/source/files/`. Processing for a specific language goes in the folder of the plugin that uses it.
- A `preset` combines `source` and `engine` plugins and returns part of the config. In `plugins`, it fills in the settings that `sdb.config.ts` leaves out. Users can then start by putting data in a folder.
  - Values written by the user win. `indexes` and similar settings are replaced table by table.
  - If two plugins return the same setting, it is an error. If the order of plugins changed the result, users could not tell which one was used.
  - `dataFolder()` reads every table in a folder and adds `query()`. `query()` reads the whole table, so the build stops for large files and asks for searches to be written. Where to put the index is written in `host`.
- The core is in `src/core/`, the commands in `src/cli/`, and presets in `src/preset/`. The top level of `src/` has the public entry points, which combine the core with the included plugins, and `project.ts`, which chooses the default host.
- The core does not import `source`, `engine`, or `host` plugins. These plugins import only the core. A `preset` imports the plugins it combines. `test/source-layout.test.mjs` checks these directions.
- The app receives only the code of the plugins used in the config. For this, files other than those in `sideEffects` of `package.json` must not run anything when they are imported.
- In checks, every plugin reads files through functions from the core, so bytes and round trips are counted in the same way. In the browser, some libraries, such as Pagefind, fetch files themselves.
- When the build and the search need the same processing, one plugin uses the same function in both. Text normalization is an example.
- Processing for a language is a part passed to the settings of an engine. Engines split text and store it in the index differently, so each plugin has its own parts. Text normalization runs in both the build and the search, and processing that needs a dictionary runs only in the build, so that the dictionary is not sent to the app.
- The inverted index of `engine/parquet` splits text into 2 or 3 characters and does no morphological analysis. Names and addresses contain many words that are not in dictionaries, and a wrong split would make them impossible to find. Use `engine/pagefind` to search Japanese text, and add columns to the source data to search by reading or tag. If there is a need to filter text in tables and rank it with custom scores, we will add a way of splitting to `tokenize`.
- For searches on an inverted index, the engine builds the index, looks up terms, and looks up the rows that match terms. Which terms to read and how to score depend on the use, so they are written in the app. `contains()`, which returns the rows that contain a string, has only one correct result, so it is provided on top of the same inverted index.
- Searches that return the top results filter before limiting the count. If the count were limited first, matching results could be lost.
- The meaning of ranks and scores differs between engines. The core does not compare scores from different engines.

## Values SDB decides and settings

How files are split is decided by rules from the size of the source data and the limits of the host. The build does not try candidates, so the same input always gives the same index.

If the rules do not work well for a table, you can change the partitioning and compression in the config. The same checks still apply.

Changing the kind of search or its settings can change the answers. Users decide which search to use after comparing the results and the amount read, and write it in `sdb.config.ts`. The build never switches the kind of search by itself.

The rules do not know how the app uses the index. `sdb optimize` takes that as input and suggests settings, as described next.

## How optimization works

A command separate from the build compares candidates and suggests changes to the config. SDB only suggests, and the user decides. `sdb benchmark` compares candidates written by the user. `sdb optimize` creates candidates that keep the answers, and follows this plan:

- The unit to compare is not one search but a list of app operations, such as "open by ID" and "find by name", each with a share. One operation may use several searches, and several searches may share one index. A file that every new client reads, such as the file list of a prefix search, is a cost of every operation, and only the shares say whether it pays off.
- The input also says how often the index is updated and what the host charges. Whether thousands of small files or one large file is better depends on the number of writes in a month and their price, which the build rules cannot know.
- After confirming that the results are the same, it compares the estimated response time (the estimated wait for the host plus the measured time of the search code), the bytes read, round trips, total size, number of files, and the requests, writes, and cost in a month.
- Candidates are measured, not estimated. Every candidate is built from the same rows and searched with the same queries, in the same way as in `sdb benchmark`. A static index gives the same numbers every time, so a measurement needs no repetition, and an estimate would have to model each file format.
- Engines propose candidates through `alternatives`, and the core measures them all in the same way. The core does not know what the settings of each file format mean.
- An engine can stand in for another one. A setting can carry `returns`, a text that names what the search returns, and settings with the same text return the same rows. Today `exact()` of `engine/parquet` and of `engine/sstable` cover the same use.
- The search starts from the current settings and moves to the best candidate, up to three times. It combines the best change of each search, because changes share the file limit of the host. It does not try every combination, because every candidate is a build.
- It first chooses the kind of search and how to split text, and compares how files are split only for the chosen ones. Choosing the kind of search automatically is not built, because it changes the answers.

In measurements so far, changing only the number of partitions seldom beats the rules by much: the rules already use the file limit of the host, and the wait depends more on round trips than on bytes. The larger gains come from what the rules cannot see: files that every client reads for the sake of a rare search, and the price of writes on hosts that are updated often.

Not built yet:

- A latency that differs between the first read of a file and later ones. On some hosts the first read is slower by two orders of magnitude, so fewer, more often read files are faster than the estimate says. The estimate needs how often each file is read, which depends on the number of searches and the number of files.
- Numbers for a client that stays open, such as in a browser. Today every number is for the first search of a new client.
- A way to skip candidates without building them. Engines could say which metrics a candidate can improve, and the core could skip those that cannot help the metric to minimize.
- More choices in how the client reads. The first one is `access.readAhead` of `inverted()`, which reads the rows of the terms together with the dictionary. It pays off when most calls of `terms()` are followed by a search, which only the workload can say.
- Answers made at build time for the queries that come most often. A table with an `exact()` search on the query is this by hand. Making it automatically needs the operation as data that the build can run, and today an operation is app code.

How correctness is confirmed depends on what is being chosen, so that candidates can be compared even when the user has not prepared the correct answers.

| Choice | How to confirm correctness |
|---|---|
| Partitioning and compression | Confirm that the results are the same as with the current settings |
| Searches with one correct answer, such as exact, substring, and areas that contain a point | Compare with the result of checking all the source data |
| Searches that people judge, such as similar strings, article ranking, and vector search | Show only the queries whose results differ from the current settings, and let the user choose the better one. The choices become examples of correct answers from then on |

- For searches that read only some of the candidates, such as vector search, the results missed are measured against a comparison with every row. People judge whether the results are useful.
- If there is no list of queries, it is created from values in the source data. It differs from real queries, so it is not used to judge ranking.
- `sdb optimize` covers the first row. The second row is next, because it needs no human judgment either. In `sdb benchmark` today, a query without a correct answer is not counted as correct, and only its bytes and the results of each candidate are shown.

## Deploy

SDB covers putting the index files on the host and switching the version that the app reads. Deploying the app itself and creating buckets are out of scope.

A `host` plugin only reads, writes, lists, and deletes files at the host. The core decides the order of uploads, the checks, and the switch, so the steps are the same for every host.

1. Build and check the index, and compare its searches with the version in use
2. Upload the files that are not there yet to the folder of the new version (`builds/<content hash>/`)
3. Check the number and size of the files, and run the searches in `check` on the uploaded files
4. Write the record of the version (`versions/<contract number>/<content hash>.json`). If a version has no record, SDB assumes the upload did not finish
5. Rewrite the file that names the version in use (`current/<contract number>.json`)

- You can also run 2 to 4 as `sdb versions upload` and 5 as `sdb versions deploy`. Going back to an earlier version runs only 5.
- Step 5 writes only if the file has not changed since it was read before the source data. This keeps a slow deploy from overwriting a later one with newer data.
- The comparison counts reads, bytes, and round trips, and never stops for a changed answer alone, because new data changes answers. Over a limit, SDB still uploads the version but skips step 5, so that a person can look at the difference and switch without building again. It compares only versions with the same contract, because one set of declarations has to read both. Nothing is stored, because both versions can be searched again at any time and queries can be private.
- A contract is what an app needs to read an index. Its number is made from the column types, search settings, and format numbers, and is also written in the generated code. Comments and layout of the generated code do not change it. Changing a search changes the number, so deployed apps keep reading the previous index. With only one version in use, switching after a change to a search would make deployed apps read an index they cannot read.
- The file that names the version in use holds a list of versions and percentages. For now, one version has 100, and a client reports an error for anything else. Dividing users among several versions needs a new format number, so that apps with an earlier SDB keep a file they can read.
- A server creates a client for each request with `createClient()`, and the clients share what they read in the `Map` passed as `memory`. It also holds the version in use, which is looked up again at an interval. The first request after the interval waits for the lookup, and the others use the version in memory. If the lookup fails, the version in memory stays in use, so a problem at the host does not stop searches that can still run. Only finished reads are shared, because in Cloudflare Workers a request cannot wait for a read that another request started.
- Both local folders and cloud storage are chosen with `host`. A folder on a server uses `versioned` of `local()` and switches in the same way as storage. To send files to another server, use a tool such as rsync.
- The host must support writing only if a file has not changed since it was read. S3 and R2 use `If-Match`, and Google Cloud Storage uses a condition on the generation number. Services that ignore this condition are not supported, because deploys running at the same time would overwrite each other.
- Creating and configuring a CDN is out of scope. It combines different services in each cloud and depends on how the app is set up. Each version has its own path, and only the file that names the version in use is `no-cache`, so versions can be switched without touching the CDN.
- Credentials come from environment variables. SDB does not use the SDKs of the clouds. The CLI or CI handles signing in, and SDB only receives temporary credentials, which keeps dependencies few.
- A deploy does not delete earlier versions. They are used to go back and to compare. `sdb versions prune` deletes them, and never one in use. It marks the records of all versions to delete before it deletes the first file, so that nobody can switch to a version with missing files.
- Workers static assets are not covered by `sdb deploy`, because the index is deployed with the app and Cloudflare handles the switch.

## Checks

- Every build checks the limits on file count and size, the column types, and the files written.
- Users write the results they expect in `check.expect`. With `check.compare`, they can also compare the answers and the amount read with the previous index. A name that `check` does not know is an error, because an ignored setting would check less than the user expects.
- Whether SDB itself splits files correctly is checked by the tests of SDB. User builds do not check every row.

## Out of scope

- Writes and updates that replace a database running on a server
- SQL analysis of large tables (not covered now). `sql()` works only on tables with `query()` or `all()`
- Normalization specific to a business, scoring candidates, and ranking. Apps do these
- Aggregation of the data returned, and drawing maps
- Collecting users' search logs. Checks and benchmarks take a list of queries and correct answers
- Deploying the app itself
