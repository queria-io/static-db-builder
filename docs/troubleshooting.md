---
description: Find the cause of an SDB error, or of missing results, and how to fix it.
sidebar:
  order: 6
---

# Troubleshooting

Search this page for the text of the error you see. When a build fails, you can still use the previous index.

## Errors from sdb build

### The source no longer matches sdb.generated.ts

```text
Error: The source no longer matches src/sdb.generated.ts:
  items.id: integer() -> text()
```

The type of a column changed. In this example, the column `id` held integers, and now has a value that is not an integer. A single value such as `A12` turns the whole column into text. An empty value also changes the type, from `text()` to `nullable(text())`.

- If the value is a mistake, fix the source data and build again.
- If the change is correct, run `npx sdb build --update`, check the types of your app, and publish the app with the new index.

To keep the type from changing with the values, set the [column type](reference/config.md#column-types) in the config.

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

A column in the config is not in the table. The names you can use are shown after `Found`. Upper and lower case must match too.

### file size budget

```text
Error: file size budget: 1202 > destination.limits.maxFile=1000 bytes. Increase buckets or change the host.
```

One file of the index is larger than the place you put it allows. Reduce the columns in the results with `select`, or use [cloud storage](guide/deploy.md#use-cloud-storage), where a file can be up to 1 GiB.

### invalid byte estimate or no partition budget

The index has more files than the [limit](reference/hosts.md#limits) of the place you put it. Remove searches you do not use from the config, or use [cloud storage](guide/deploy.md#use-cloud-storage), which has no limit on the number of files.

### needs a package

Some searches, such as `pagefind()` and `sql()`, need another package. Install it with the command in the message.

### Out of memory

The build can use up to 2 GiB of memory. For a large table, raise the limit in the config, as in `limits: { buildMemoryBytes: 8 * 1024 ** 3 }`.

## Errors in your app

To tell errors apart in the code of your app, use their `code`, because the text may change. [Errors](reference/client.md#errors) has a list.

### The content of … is not a file of the index

```text
The content of sdb/manifest.json is not a file of the index: Unexpected token '<', "<!doctype "... is not valid JSON. The server must answer with 404 when a file is not there, not with a page.
```

For other files of the index, the middle of the message is `parquet file invalid (footer != PAR1)`.

The server returned an HTML page instead of a file of the index. Open the URL of `manifest.json` in the browser to see what the server returns.

- Single-page app servers return `index.html` for paths that do not exist. Return 404 for the folder of the index instead. For the Vite development server, set `appType: "mpa"` in `vite.config.ts`.
- If the site is in a subfolder, write the folder, as in `from: "/<repository>/"`.
- If the index is not on the server, run `sdb build` and then build the app. Also check that the files you upload include `public/sdb/`.

### missing index version

There is no index at the URL in `from`. Check that it is the URL of the folder that contains `sdb/`. Do not include `sdb/` in the URL.

### missing current/….json

The storage has no index that this app can use. Check the URL in `from`. If you set `prefix` in `host`, the URL needs it too. If the URL is right, you changed searches or columns after the last deploy. Run `sdb deploy`. See [When you change searches or columns](guide/deploy.md#when-you-change-searches-or-columns).

### 403 sdb/manifest.json

403 means that the app has no permission to read the file. Check that the bucket is public. Some storage services also return 403 when a file does not exist, so check the URL in `from` too.

### Failed to fetch

The browser could not connect, or blocked the request. If the index is on another domain than the page, allow `GET` and the `Range` header in the CORS settings of the storage. See [Use cloud storage](guide/deploy.md#use-cloud-storage).

### Missing index file

```text
Error: Missing index file sdb/parquet/items/byId/0.parquet. The index is not complete, or the app uses a version that was deleted.
```

There was a deploy after the page was opened, and the earlier files are gone. Reload the page. With cloud storage, keep at least two versions when you use `sdb versions prune`. If the error stays after a reload, some files were not uploaded.

### incompatible index

The index and `sdb.generated.ts` were built with different settings. Run `npx sdb build`, and publish the index and the app together.

### id expects an integer

The app passed a value of another type, such as text, for a column of integers. Values from a URL are text, so convert them first, as in `Number(id)`.

### Pass range to createClient

`sqlite()` and `nearest()` read only part of a file. If you pass `files` to `createClient`, also pass `range`, a function that reads part of a file. `open.ts` in [Autocomplete, SQL, and vector search](more-searches.md#2-search-from-nodejs) is an example. When you pass a URL as `from`, you need neither.

### The query read more than 4194304 bytes

An SQL search stops when it reads more than 4 MiB. In `indexes` of `sqlite()`, add an index that starts with the columns you use in `where`. If that is not enough, raise the limit by passing `{ maxReadBytes }` as the third argument of the search.

### contains requires at least 2 characters

`contains()` cannot search for one character. Skip the search until the user has typed two, as in the [tutorial](getting-started.md#6-make-the-search-page), or use `prefix()`.

## A search does not find a row

- `exact` finds only the same value as in the data. Searching for `lamp` does not find "Lamp". To ignore case, use `contains` or `prefix` without `normalize: []` in the config.
- Check that the value in `where` is the same as in the data. For a value that is not in the data, the results are empty and there is no error.
- If you see the data from before an update, reload the page. If that does not help, check that `manifest.json` has `Cache-Control: no-cache`.
- If you use cloud storage and changed searches or columns, deploy the app too. Until then, the app reads the previous index. See [When you change searches or columns](guide/deploy.md#when-you-change-searches-or-columns).

Write the rows that must always be found in [`check.expect`](guide/check.md). The build then stops when one of them is no longer found.

## Searches are slow or read too much

Check these in order.

1. Do you call `createClient` only once? If you call it for each search, the same data is read again and again.
2. Does `select` include columns that you do not show?
3. Is the column that you always filter with `where` in `filterBy`?
4. Do you use `query()` on a large table? It reads the whole table. When you know which column you search, use `exact`, `prefix`, or `contains`.

Pass `onRead` to `createClient` to see which files a search read, and their sizes. You can also let [`sdb optimize`](guide/optimize.md) look for faster settings.

## Ask for help

If you cannot solve the problem, open an [issue](https://github.com/udus122/static-db-builder/issues) with the text of the error, the version of SDB, and your `sdb.config.ts`.
