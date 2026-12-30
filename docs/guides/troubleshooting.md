---
description: Diagnose and fix SDB build errors, runtime client errors, missing search results, and slow queries.
sidebar:
  order: 16
---

# Troubleshooting

Search this page (`Ctrl+F` / `Cmd+F`) for the error message you see.

## Errors from sdb build

When a build fails, the previous index remains intact and continues to work.

### The source no longer matches sdb.generated.ts

```text
Error: The source no longer matches src/sdb.generated.ts:
  items.id: integer() -> text()
```

An inferred column type changed. In this example, `id` previously contained only integers but now contains a non-integer value—a single value like `A12` turns the entire column into text. Introducing a `null` value (such as an empty CSV cell) also changes `text()` to `nullable(text())`.

- If the value is a data bug, fix the source file and rebuild.
- If the schema change is intentional, run `npx sdb build --update`, type-check your app, and deploy the app alongside the new index.

To prevent inferred types from drifting with source values, declare explicit [column types](../reference/config.md#column-types) in `sdb.config.ts`.

### cannot be read as CSV

```text
Error: items.csv, line 3002: Original Line: 9
Expected Number of Columns: 2 Found: 1
```

A row has a different column count from the header, or a quote (`"`) is unclosed. When no line number is reported, check that:

- The first row contains column headers (remove titles, notes, or blank lines above it).
- Line endings are consistent throughout the file (mixing CRLF and LF can break parsing).
- Fields are comma-separated rather than tab- or semicolon-delimited.

### unknown column

```text
Error: indexes.items.search: unknown column dept. Found: id, title, department
```

A column referenced in `sdb.config.ts` does not exist in the table. Available columns are listed after `Found` (names are case-sensitive).

### file size budget

```text
Error: file size budget: 1202 > destination.limits.maxFile=1000 bytes. Increase buckets or change the host.
```

An index file exceeds your host's single-file size limit. Trim returned columns with `select`, or switch to [cloud storage](deploy.md#use-cloud-storage), which allows files up to 1 GiB.

### invalid byte estimate or no partition budget

SDB cannot fit the index partitions within your host's [file-count limit](../reference/hosts.md#limits), or the table's estimated partition size cannot be budgeted across the remaining file slots. Remove unused indexes from `sdb.config.ts`, or switch to [cloud storage](deploy.md#use-cloud-storage), which has no file-count limit.

### needs a package

Some search engines, such as `pagefind()` and `sql()`, require an optional peer package. Install it using the command printed in the error message.

### Out of memory

Builds are capped at 2 GiB of memory by default. For large tables, raise the limit in `sdb.config.ts`, for example `limits: { buildMemoryBytes: 8 * 1024 ** 3 }`.

## Errors in your app

To handle runtime errors programmatically in your app, match on `SdbError.code` rather than the error message, which may change between releases. See [Errors](../reference/client.md#errors) for the full list of codes.

### The content of … is not a file of the index

(`SDB_READ_FAILED`)

```text
The content of sdb/manifest.json is not a file of the index: Unexpected token '<', "<!doctype "... is not valid JSON. The server must answer with 404 when a file is not there, not with a page.
```

For Parquet index files, the middle of the message instead reads `parquet file invalid (footer != PAR1)`.

The server returned an HTML page (usually an SPA fallback) instead of an index file. Open the `manifest.json` URL directly in your browser to inspect what is being served:

- Single-page app servers often return `index.html` for unknown paths; configure the index directory to return `404` for missing files. In Vite's dev server, set `appType: "mpa"` in `vite.config.ts`.
- If the site is hosted under a subpath, pass the subpath in `from`, such as `from: "/<repository>/"`.
- If the index files were not deployed, run `sdb build` before building your app and confirm `public/sdb/` is included in the deployed assets.

### missing index version

(`SDB_MISSING_FILE`)

No index was found at the URL passed to `from`. Pass the URL of the parent directory that contains `sdb/`—do not include `sdb/` itself in `from`.

### missing current/….json

(`SDB_MISSING_FILE`)

Storage has no index matching your app's current schema and search contract. Verify the `from` URL (including any `prefix` configured on `host`). If the URL is correct, you changed searches or columns since the last deploy—run `sdb deploy`. See [When you change searches or columns](deploy.md#when-you-change-searches-or-columns).

### 403 sdb/manifest.json

(`SDB_READ_FAILED`)

HTTP 403 means the client lacks permission to read the file. Confirm the bucket is publicly readable (or that your server runtime has IAM access). Because some storage providers also return 403 for missing keys, double-check the `from` URL as well.

### Failed to fetch

(`SDB_READ_FAILED`)

The browser could not connect or blocked the request. When the index is served from a different origin than the page, allow `GET` and the `Range` header in your storage bucket's CORS policy. See [Use cloud storage](deploy.md#use-cloud-storage).

### Missing index file

(`SDB_MISSING_FILE`)

```text
Error: Missing index file sdb/parquet/items/byId/0.parquet. The index is not complete, or the app uses a version that was deleted.
```

A deploy removed the previous version's files after this page was opened. Reloading the page resolves it. On cloud storage, keep at least two versions when running `sdb versions prune`. If the error persists after reloading, some files were never uploaded.

### incompatible index

(`SDB_INCOMPATIBLE_INDEX`)

The index files and `sdb.generated.ts` were built from different configs or incompatible SDB versions. Run `npx sdb build` and deploy both the index and the app together.

### id expects an integer

(`SDB_INVALID_ARGUMENT`)

A non-integer value (such as a string) was passed to an integer column search. Query parameters parsed from a URL are strings—convert them first with `Number(id)`.

### Pass range to createClient

(`SDB_INVALID_ARGUMENT`)

`sqlite()` and `nearest()` perform byte-range reads. When passing a custom `files` reader to `createClient`, also pass a `range` reader (see `sql.ts` in [SQL search with SQLite](sqlite.md#search-with-sql)). Neither is needed when using `from` with a URL.

### The query read more than 4194304 bytes

(`SDB_READ_FAILED`)

SQL searches abort after reading more than 4 MiB. Add an index in `sqlite()`'s `indexes` starting with the columns used in `where`, or raise the per-query cap by passing `{ maxReadBytes }` as the third argument.

### contains requires at least 2 characters

(`SDB_INVALID_ARGUMENT`)

`contains()` requires at least two characters. Guard short inputs in your app as shown in [Getting started](../getting-started.md#2-configure-search-indexes), or switch to `prefix()`.

## A search does not find a row

- `exact` matches values verbatim (`lamp` will not match `"Lamp"`). For case-insensitive matching, use `contains` or `prefix` without `normalize: []`.
- Confirm the value passed in `where` matches the data exactly; unmatched filter values return an empty array without throwing an error.
- If stale data appears after an update, reload the page. If it persists, verify `manifest.json` is served with `Cache-Control: no-cache`.
- When using cloud storage after modifying searches or columns, you must also deploy the updated app; until then, the live app keeps reading the previous index. See [When you change searches or columns](deploy.md#when-you-change-searches-or-columns).

Add critical queries to [`check.expect`](check.md) so every build verifies them automatically.

## Searches are slow or read too much

Check these items in order:

1. Are you calling `createClient` once and reusing it? Creating a new client on every search discards cached reads.
2. Does `select` include columns you never display?
3. Are columns you regularly filter with `where` declared in `filterBy`?
4. Are you calling `query()` on a large table? `query()` scans the entire table; use `exact`, `prefix`, or `contains` when you know which column to search.

Pass `onRead` to `createClient` to log each read, its size, and its time:

```ts
const db = await createClient(search, {
  from: "https://data.example.com/",
  onRead: (path, bytes, { start, end, offset }) =>
    console.log(path, offset ?? "", bytes, start.toFixed(), end.toFixed()),
})
```

Compare `start` and `end` to see which reads overlapped. If one read started after another ended, it may have waited for the earlier result. Timing alone cannot confirm that dependency. The files read first are the manifest and the index files, and the rows come last.

Run [`sdb optimize`](optimize.md) to evaluate faster configurations.

## Ask for help

If the issue persists, open a [GitHub issue](https://github.com/udus122/static-db-builder/issues) with the full error message, your SDB version, and your `sdb.config.ts`.
