---
description: Find the cause of an SDB error, or of missing results, and how to fix it.
sidebar:
  order: 6
---

# Troubleshooting

Search this page for the text of the error. When a build fails, the previous index and `sdb.generated.ts` stay as they were.

## Errors from sdb build

### The source no longer matches sdb.generated.ts

```text
Error: The source no longer matches src/sdb.generated.ts:
  items.id: integer() -> text()
```

The type of a column changed. A common cause is one unexpected value in a CSV, such as `A12` in a column of numbers. An empty value also changes the type, from `text()` to `nullable(text())`.

- If the value is a mistake, fix the source data and build again.
- If the change is correct, run `npx sdb build --update`, type-check your app, and release the app with the new index.

To keep a column as text whatever it contains, set its type. See [Column types](reference/config.md#column-types).

### cannot be read as CSV

```text
Error: items.csv, line 3002: Original Line: 9
Expected Number of Columns: 2 Found: 1
```

A line has more or fewer columns than the others, or a quote (`"`) has no closing one. When the message has no line number, also check these:

- The first line has the column names. Delete titles, notes, and empty lines above it.
- Every line ends the same way. A file that was edited with several tools can have both CRLF and LF.
- Values are separated by commas, not by tabs or semicolons.

### unknown column

```text
Error: indexes.items.search: unknown column dept. Found: id, title, department
```

The config names a column that is not in the table. Use one of the names after `Found`. Column names are case-sensitive.

### file size budget

```text
Error: file size budget: 1202 > destination.limits.maxFile=1000 bytes. Increase buckets or change the host.
```

One file of the index is larger than the host accepts. Return fewer columns with `select`, or put the index in [cloud storage](guide/deploy.md#use-cloud-storage), where a file can be up to 1 GiB.

### invalid byte estimate or no partition budget

The index needs more files than `maxFiles` of the host allows. Remove searches that your app does not use, or put the index in [cloud storage](guide/deploy.md#use-cloud-storage), which has no limit on the number of files. [Limits](reference/hosts.md#limits) lists the limit of each host.

### needs a package

Some searches use a package that you install yourself, such as `pagefind()` and `sql()`. Run the command in the message.

### Out of memory

DuckDB may use 2 GiB during the build. For a large table, raise `buildMemoryBytes`, as in `limits: { buildMemoryBytes: 8 * 1024 ** 3 }`.

## Errors in your app

Most of these errors have a `code`, which stays the same when the message changes. See [Errors](reference/client.md#errors).

### The content of … is not a file of the index

```text
The content of sdb/manifest.json is not a file of the index: Unexpected token '<', "<!doctype "... is not valid JSON. The server must answer with 404 when a file is not there, not with a page.
```

For other files of the index, the middle of the message is `parquet file invalid (footer != PAR1)`.

The server returned an HTML page instead of a file of the index. Open the URL of `manifest.json` in the browser to see what the server returns.

- Single-page app servers return `index.html` for paths that do not exist. Return 404 for the folder of the index instead. For the Vite development server, set `appType: "mpa"` in `vite.config.ts`.
- If the site is in a subfolder, add it to the URL, as in `from: "/<repository>/"`.
- If the file does not exist on the server, run `sdb build` before you build the app, and check that `public/sdb/` is part of what you upload.

### missing index version

There is no `manifest.json` at the URL in `from`. Check the URL. It is the folder that contains `sdb/`, not `sdb/` itself.

### missing current/….json

The storage has no index for the settings of this app. Check the URL in `from`, including the `prefix` of the host. If the URL is right, the searches or columns changed after the last deploy, so run `sdb deploy`. See [When you change searches or columns](guide/deploy.md#when-you-change-searches-or-columns).

### 403 sdb/manifest.json

The number is the HTTP status that the host returned. 403 usually means that the bucket is not public. Some storage services also return 403 for a file that does not exist when the reader may not list the bucket.

### Failed to fetch

The browser blocked the request or could not connect. When the index is on another domain, allow `GET` and the `Range` header in the CORS settings of the storage. See [Use cloud storage](guide/deploy.md#use-cloud-storage).

### Missing index file

```text
Error: Missing index file sdb/parquet/items/byId/0.parquet. The index is not complete, or the app uses a version that was deleted.
```

The client was created before a deploy, and the files it knows are gone. Create the client again, for example by reloading the page. With cloud storage, keep at least two versions when you run `sdb versions prune`. If it also happens with a new client, some files were not uploaded.

### incompatible index

The index and `sdb.generated.ts` come from different settings. Run `npx sdb build`, and release the index and the app together.

### id expects an integer

The app passed a value of another type, such as the string `"123"` from a URL for a column of integers. Convert it first, as in `Number(id)`. The error has the `code` `SDB_INVALID_ARGUMENT`. See [Errors](reference/client.md#errors).

### Pass range to createClient

The config has a search that reads parts of a file, such as `sqlite()` or `nearest()`. If you wrote your own `files`, add `range`. `createClient(search, { from: url })` needs neither. See [Client](reference/client.md).

### The query read more than 4194304 bytes

An SQL query stops when it reads more than 4 MiB, usually because no index of `sqlite()` starts with the columns of its conditions. Add such an index to `indexes`. If the query needs to read that much, pass `{ maxReadBytes }` as the third argument.

### contains requires at least 2 characters

`contains()` cannot search for one character. Skip the search until the user has typed two, as in the [tutorial](getting-started.md#6-make-the-search-page), or use `prefix()`.

## A search does not find a row

- `exact` finds only the value as it is written in the data, so `exact("title")` does not find "Lamp" when you search for `lamp`. `contains` and `prefix` ignore case, unless the config has `normalize: []`.
- A value in `where` must be the same as the value in the data. If the value does not exist, you get no rows and no error.
- If the page still shows earlier data, reload it. A client keeps the version that it opened. If that does not help, check that `manifest.json` is served with `Cache-Control: no-cache`.
- With cloud storage, the deployed app keeps reading the index that was built for it after you change searches or columns. See [When you change searches or columns](guide/deploy.md#when-you-change-searches-or-columns).

Add the rows that must always be found to [`check.expect`](guide/check.md). The build then stops when one of them is missing.

## Searches are slow or read too much

Pass `onRead` to `createClient` to see which files a search reads and how large they are.

- Return only the columns that you show, with `select`.
- Add `filterBy` for a column that you always filter by.
- `query()` reads the whole table on the first call. For a fixed column, use `exact`, `prefix`, or `contains`.
- Create the client once and reuse it. It keeps the manifest, the term dictionary of `contains`, and the tables of `query()` and `all()`.

[`sdb optimize`](guide/optimize.md) tries other settings and measures them on your data.

## Ask for help

If the error is not here, open an [issue](https://github.com/queria-io/static-db-builder/issues) with the text of the error, the version of SDB, and your `sdb.config.ts`.
