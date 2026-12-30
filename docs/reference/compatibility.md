---
description: Stability guarantees for static-db-builder across updates, and what may still change.
sidebar:
  order: 6
---

# Compatibility

While `static-db-builder` is in `0.x`, updates may require code changes or rebuilding indexes. Check the release notes before upgrading.

Starting at `1.0`, the APIs and behaviors below remain compatible within a major version. Breaking changes to them bump the major version (e.g., `2.0`).

## What stays the same from 1.0

| Area | Guarantee |
|---|---|
| Config | `sdb.config.ts` settings and functions imported from `static-db-builder/config`, `source/*`, `engine/parquet`, `engine/pmtiles`, `host/*`, and `preset/*` remain compatible |
| Client | Functions in `static-db-builder/client`, generated search methods, their arguments, and their result shapes remain compatible (new optional fields and options may be added) |
| Errors | [Error codes](client.md#errors) remain stable; human-readable error messages may change |
| Generated file | Newer clients in the same major version read `sdb.generated.ts` produced by earlier releases; rebuilding may change generated code |
| Index | Newer clients in the same major version read indexes built by earlier releases. Indexes built by a newer release may require an updated client, in which case deployed apps [continue reading the previous index](../guides/deploy.md#when-you-change-searches-or-columns) |
| CLI | Command names, option flags, and success/failure exit codes remain stable; terminal output formatting may change |

## What can still change after 1.0

- Experimental engines (`sstable`, `vector`, `sqlite`, `zarr`) and the Pagefind engine
- Plugin and scripting entry points (`static-db-builder/plugin`, `static-db-builder/build`, `static-db-builder/check`, `static-db-builder/audit`)
- `static-db-builder/engine/parquet/internals` and the APIs in [Internals and low-level API](internals.md)
- `static-db-builder/source/fdl` (depends on `@queria-io/fdl`, which is currently `0.x`)
- Exported symbols not documented on this site
- Internal file partitioning, read counts, and transfer sizes

## External dependencies

- `order`, `views()`, and `csv()` `types` use DuckDB SQL; DuckDB upgrades can change expression evaluation behavior.
- `sql()` supports the SQL subset implemented by [Squirreling](https://github.com/hyparam/squirreling).
- Timestamps without a time zone are interpreted as UTC.
- Building requires Node.js 22.18 or later. A minor release may drop support for Node.js versions that have reached end of life.
