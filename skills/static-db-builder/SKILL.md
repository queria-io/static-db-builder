---
name: static-db-builder
description: Add search to a site, an app, or an API without a database server, using SDB (static-db-builder). Use it to search a CSV, Parquet, or DuckDB table by ID, by part of a name, by location, or by words in articles, to write or change sdb.config.ts, and to fix errors from the sdb command.
license: MIT
---

# SDB (static-db-builder)

SDB reads a table and builds search files. The app reads those files over HTTP and calls typed functions. No server runs for the search.

## Read the docs of the installed version first

The settings change between versions, so do not write them from memory. The docs are in the package:

- `node_modules/static-db-builder/docs/`, with the same paths as below
- If that folder is missing, https://sdb.staticdatabase.org/llms.txt lists every page. Add `.md` to the URL of a page to get Markdown. The site describes the latest version

| Task | Page |
|---|---|
| Build a first search page | `docs/getting-started.md` |
| Choose a search function | `docs/guides/engines.md`, `docs/reference/search.md` |
| Point to the data, set column types | `docs/reference/config.md` |
| Call the searches from React, Workers, Node.js, Lambda, or Cloud Run | `docs/guides/apps.md` |
| Put the index in S3, Google Cloud Storage, or R2 | `docs/guides/deploy.md`, `docs/reference/hosts.md` |
| Rebuild on a schedule | `docs/guides/schedule.md` |
| Fix an error, a missing result, or a slow search | `docs/guides/troubleshooting.md` |

## Check that SDB fits

Tell the user and suggest a database server or an API instead when:

- Users of the app add or change rows, or a change must appear within seconds.
- Users may see different rows. Anyone who can download the index can read every row and column in it.

The index has every column by default. Before a build, look for columns that must not be public, such as costs, emails, or internal notes, and list only the public ones in the config, as in `select: { products: ["id", "name"] }`.

## Steps

1. Look at the data: the columns, the types, the number of rows, and a few values. IDs with leading zeros must stay text.
2. Ask what the users type, and choose one function for each kind of input. Start with `static-db-builder/engine/parquet`: `exact` for an ID, `prefix` for autocomplete, `contains` for part of a name, `covers` for the area that contains a point. For the places nearest to a point, copy the example in `docs/guides/places.md`. Use `pagefind` for words in long text.
3. Write `sdb.config.ts`, and run `npx sdb build`. The project needs `"type": "module"` in `package.json`, and a browser app needs a bundler such as Vite. For a new project, run `npx static-db-builder init <folder>` and change the data and the config. `docs/getting-started.md` explains the files.
4. Import `search` from the generated `sdb.generated.ts` in the app, and pass it to `createClient` from `static-db-builder/client`. Create the client once and reuse it.
5. Add `check.expect` with one or two searches whose results the user knows, and build again. A later build then stops before it replaces a good index with a wrong one.
6. Add the output folder and `.sdb/` to `.gitignore`. Commit `sdb.generated.ts`. Never deploy `.sdb/`, because it has a copy of every column.
7. To try a search without a browser, pass `files` to `createClient`, as in `try.ts` of `docs/guides/apps.md`. `createClient(search)` alone works only in a browser. Then run the app, search for a value that is in the data, and confirm the result.

## Rules

- Do not edit `sdb.generated.ts`. Change the config and build again.
- When the build says that the source no longer matches the generated code, read what changed. Use `--update` only when the change is intended.
- `contains` needs at least 2 characters of input. Handle shorter input in the app.
- Import only `static-db-builder/client` and the generated file in the app. The modules for the config load DuckDB.
- With `filterBy`, a search with `limit` but without `where` can return rows of only one category. To show a mix, leave out `limit`, sort, and take the first rows.
- To update the data of a running server without a restart, use a host with versions, `from`, and `memory`, as in "Search API on Node.js" of `docs/guides/apps.md`.
- Leave `layout` and `limits` at their defaults. To make a search faster, measure with `npx sdb optimize` or `npx sdb benchmark` first.
- `sdb deploy`, `sdb versions deploy`, and `sdb versions prune` change what users see or delete old versions. Ask the user before you run them, and take credentials only from the environment.
