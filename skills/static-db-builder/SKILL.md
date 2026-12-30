---
name: static-db-builder
description: Add search to a site, an app, or an API without a database server using SDB (static-db-builder). Use it to index CSV, Parquet, DuckDB, or FDL tables by ID, prefix, substring, location, or full-text, write or edit sdb.config.ts, and troubleshoot sdb errors.
license: MIT
---

# SDB (static-db-builder)

SDB builds static search indexes and a typed TypeScript client from tabular datasets. Your app fetches only the index files each query needs over HTTP—no database server required.

## Read the installed version's docs first

Options change between releases, so do not write configs from memory. Read the docs bundled with the package:

- `node_modules/static-db-builder/docs/` (same relative paths as below)
- If that folder is unavailable, fetch https://sdb.staticdatabase.org/llms.txt for the page list (append `.md` to any page URL for Markdown; the site tracks the latest version).

| Task | Page |
|---|---|
| Build a first search page | `docs/getting-started.md` |
| Choose a search function and engine | `docs/guides/engines.md`, `docs/reference/search.md` |
| Load multiple tables, SQL views, or `dataFolder()` | `docs/guides/sources.md`, `docs/reference/config.md` |
| Integrate with React, Workers, Node.js, Lambda, or Cloud Run | `docs/guides/apps.md` |
| Deploy to S3, Google Cloud Storage, or R2 | `docs/guides/deploy.md`, `docs/reference/hosts.md` |
| Schedule rebuilds with GitHub Actions | `docs/guides/schedule.md` |
| Fix build errors, runtime errors, or slow queries | `docs/guides/troubleshooting.md` |

## Check whether SDB fits

Tell the user and recommend a database server or backend API instead when:

- Users need to write or update rows, or changes must appear within seconds.
- Different users must see different rows—published index files are publicly downloadable.

Every column is published by default. Before building, check for private columns (such as costs, emails, or internal notes) and restrict output using the top-level `select` allowlist (for example, `select: { products: ["id", "name"] }`).

## Workflow

1. Inspect the dataset: columns, types, row count, and sample values. Keep IDs with leading zeros as text.
2. Choose one search function per query pattern. Start with `static-db-builder/engine/parquet`: `exact` for IDs, `prefix` for autocomplete, `contains` for substrings, `covers` for point-in-polygon lookups. For nearest-neighbor places, follow `docs/guides/places.md`. Use `pagefind` for full-text articles.
3. Write `sdb.config.ts` and run `npx sdb build`. The project needs `"type": "module"` in `package.json`, and browser apps need a bundler such as Vite. For a new project, run `npx static-db-builder init <folder>` and customize the sample (see `docs/getting-started.md`).
4. Import `search` from `sdb.generated.ts` and pass it to `createClient` from `static-db-builder/client`. Create the client once in browser apps and reuse it.
5. Add `check.expect` with one or two known queries and rebuild so future builds fail before replacing a good index with bad results.
6. Add the index output folder and `.sdb/` to `.gitignore`, and commit `sdb.generated.ts`. Never deploy `.sdb/`, which contains a full copy of the source data.
7. To test queries in Node.js without a browser, pass `files` to `createClient` as shown in `try.ts` in `docs/guides/apps.md` (`createClient(search)` alone requires a browser). Run the app and confirm real queries return expected rows.

## Rules

- Do not edit `sdb.generated.ts`; change `sdb.config.ts` and rebuild.
- When `sdb build` reports a schema mismatch against `sdb.generated.ts`, inspect the diff and use `--update` only if the change is intentional.
- `contains()` requires at least 2 characters; guard shorter input in application code.
- Import only `static-db-builder/client` and `sdb.generated.ts` in client code—config modules load DuckDB.
- With `filterBy`, passing `limit` without `where` can return rows from only one category; omit `limit`, sort client-side, and slice when you need mixed categories.
- To pick up data updates in a long-running server without restarting, use a versioned host, `from`, and a shared `memory` `Map` (see "Search API on Node.js" in `docs/guides/apps.md`).
- Keep `layout` and `limits` at defaults; measure with `npx sdb optimize` or `npx sdb benchmark` before tuning.
- `sdb deploy`, `sdb versions deploy`, and `sdb versions prune` modify production or delete old versions. Ask the user before running them, and read credentials only from environment variables.
