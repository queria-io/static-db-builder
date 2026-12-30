---
description: Architecture, terminology, design priorities, and responsibilities of core and plugins in SDB.
sidebar:
  order: 1
---

# SDB design

This document is for contributors adding or changing features in SDB. To use SDB in an application, see [Getting started](../getting-started.md).

## Purpose

In a static database, the application queries data by reading static files directly over HTTP without a database server. SDB lets you build, validate, optimize, and deploy multiple kinds of static indexes from a single configuration.

Building a static database by hand requires partitioning source data to match your queries and writing matching client code. Whenever the partitioning layout changes, both the build and the client must be updated in lockstep—if new client code reads incompatible files, queries silently return wrong results.

SDB generates both the index files and the typed client definition from `sdb.config.ts`, verifies query results before switching versions, and preserves the previous version on failure.

## Architecture and terminology

SDB reads tables from a `source`, builds index files with one or more `engine` plugins, and publishes them to a `host`. The client reads only the files each query needs from that `host`.

![How source, indexes, and host in the config relate to the files created by the build, the host, and the app](../structure.png)

The following example combines two engines (`parquet` and `pagefind`):

```ts
import { csv } from "static-db-builder/source/csv"
import { exact } from "static-db-builder/engine/parquet"
import { pagefind } from "static-db-builder/engine/pagefind"
import { r2 } from "static-db-builder/host/r2"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      search: pagefind({ fields: ["title"], select: ["id", "title"], language: "en" }),
    },
  },
  host: r2({ accountId: "<account ID>", bucket: "my-search" }),
}
```

This configuration produces the following files:

![How source, indexes, and host in the config relate to the local files, the files on R2, and the app](../config-and-files.png)

| Term | Meaning | Where it appears |
|---|---|---|
| Source | Plugin that reads source tables and pins their version | `source` in `sdb.config.ts` |
| Table | A single table from the source; column types are inferred or declared per table | Top-level key in `indexes` (e.g. `db.items`) |
| Index | A named query method on a table, including full-table readers such as `all()` | Second-level key in `indexes` (e.g. `db.items.byId()`) |
| Engine | Plugin that builds index files and implements client-side reading; one engine can provide multiple index types | `static-db-builder/engine/…` |
| Host | Plugin for the deployment target; defines file count/size limits, Range support, and upload logic | `host` in `sdb.config.ts` |
| Core | Orchestrates plugins, runs checks, generates client code, and manages atomic version switches | `src/core/` |
| Manifest | Metadata listing the index version, active engines, and per-engine layout metadata | `manifest.json` |
| Generated code | Column types and index definitions imported by the app | `sdb.generated.ts` |
| Contract | Schema, search settings, and format versions required for client compatibility; hashed into version pointer filenames | Generated code, `current/<contract hash>.json` |
| Client | Runtime reader in the app that fetches only the files required by a query | `createClient()` |

Key distinctions:

- `parquet` exists as both a source (`source/parquet`) and an engine (`engine/parquet`). You can read CSV input and still build Parquet indexes.
- An SDB engine is a static index format and reader, not a general-purpose SQL engine like DuckDB.
- `manifest.json` is an SDB-specific format and is unrelated to Apache Iceberg manifests.
- For bundled deployments alongside your app, `host` defaults to `local()`. For cloud storage, SDB stages builds in `.sdb/build` before uploading.

## Design priorities

When trade-offs conflict, evaluate them in this order:

1. **Correctness**: For a given version and query, never drop matching rows, duplicate rows, violate guaranteed ordering, or mix files from different versions.
2. **Query latency**: Measure cold (first query) and warm (subsequent query) latency separately.
3. **Bytes and requests read**: Minimize bytes transferred and HTTP requests per query, including client initialization.
4. **Simplicity**: Keep configuration, client logic, and recovery procedures easy to understand.
5. **Build and distribution cost**: Minimize build time, compute, write operations, and uploaded bytes.

Correctness is non-negotiable. Reducing build or upload cost never justifies a default that adds extra reads or latency to every query. Measure update costs and per-query costs separately, and prefer skipping rebuilds or uploads of unchanged files over degrading read performance.

## Design principles

1. **Prefer existing file formats**: Store index data in established formats such as Parquet rather than inventing binary formats. SDB's own formats are limited to JSON metadata (`manifest.json`, `current/*.json`, and result row JSON), with the experimental `engine/sstable` as an intentional exception to minimize write counts on object storage such as R2.
2. **Reuse existing open-source tools** rather than reimplementing full-text or SQL engines.
3. **Keep common configurations concise**, and expose extensibility through plugins for advanced cases.
4. **Keep app- and language-specific logic out of the core**.
5. **Fail fast at build time** with actionable error messages stating what failed and how to fix it.
6. **Never silently change query semantics**: Users explicitly choose settings that affect search results; SDB only auto-tunes layout parameters that preserve identical results.
7. **Provide sensible defaults for measurement-dependent settings**, so both humans and AI agents can write working configs without manual tuning.

## Scope and boundaries

SDB builds and serves static search indexes for read-heavy applications. See [Engine comparison](../guides/engines.md) for the full catalog of supported search functions and how they map to the eight static database patterns.

Architectural boundaries:

- **Tabular analytics**: SDB focuses on prebuilt search indexes (dictionaries, hash partitions, spatial cells) rather than ad-hoc analytical queries over large tables. For large-scale SQL analytics, query Parquet, Iceberg, or Frozen DuckLake tables directly with DuckDB.
- **Data publishing**: To publish versioned datasets with documentation for external consumers, use a dataset publisher such as [FDL](https://fdl.queria.io) rather than SDB, which targets application-specific search indexes.
- **Routing and tiles**: `engine/pmtiles` is format-agnostic and can serve map, elevation, or routing tiles. Road/network routing logic lives in external libraries such as [Routes](https://github.com/queria-io/routes), while SDB handles tile deployment, versioning, checks, and benchmarks via `pmtiles()`.
- **Host and source constraints**: Engines can write any file format, subject to two current boundaries: hosts without HTTP Range support (such as Workers static assets) require splitting data into whole files of at most 25 MiB, and sources currently return tabular schemas (rows and columns), so reading native array formats directly would require a core source extension.
- **Adding new engines**: A new engine is warranted only when existing engines cannot cover a use case, or when benchmarks show measurably better correctness or lower read cost for an existing use case.

Out of scope:

- Server-side writes or transactional updates replacing an OLTP database
- Business-specific normalization, custom candidate scoring, or cross-engine ranking (implement these in application code)
- Map rendering and post-search analytical aggregation
- Collecting user search logs (pass query sets directly to checks and benchmarks)
- Deploying the application itself or provisioning cloud buckets/CDNs

## How queries execute

Static storage cannot execute compute, so the client runs every query in three stages:

1. **Locate candidate files** using metadata in `manifest.json` (or the engine's own index, as in Pagefind).
2. **Fetch only those files or byte ranges**.
3. **Apply remaining filters and ordering** client-side.

Latency is dominated by sequential network round trips and bytes read. In `engine/parquet`, each index type differs in its partition key and file layout:

| Index | Key | Partitioning |
|---|---|---|
| `exact` | Column value | Hash-partitioned |
| `prefix` | Column value | Sorted and range-partitioned; min/max values stored in `manifest.json` |
| `contains`, `inverted` | Character n-gram tokens | Hash-partitioned by token |
| `covers` | Overlapping grid cell IDs | Hash-partitioned by cell ID; polygons are clipped per cell and checked client-side |

String keys are hashed using the [Apache Iceberg bucket transform](https://iceberg.apache.org/spec/#bucket-transform-details).

## Build and runtime flow

```text
sdb.config.ts
  → read source tables and infer/validate column types
  → build index files via engines
  → verify host limits, schema compatibility, and check queries
  → atomically switch index and generated code (preserving previous version on failure)

app → src/sdb.generated.ts → manifest.json → required index files
(with cloud storage, current/<contract hash>.json is fetched before manifest.json)
```

- Applications import only `static-db-builder/client` and `sdb.generated.ts`, keeping build-time dependencies (such as DuckDB) out of app bundles.
- `sdb.generated.ts` stores column types and index signatures, while partitioning details live in `manifest.json`. Data-only updates therefore leave `sdb.generated.ts` unchanged.
- If source column types or engine semantics change, `sdb build` fails until you explicitly accept the change with `sdb build --update`.
- `sdb deploy` refuses to deploy if the config contract no longer matches `sdb.generated.ts`, preventing a live app from silently reading stale data.
- Metadata embedded in `sdb.generated.ts` is stored in a comment line so code formatters do not break compatibility checks.

## Core and plugin responsibilities

| Component | Owns | Does not own |
|---|---|---|
| Core | Column types, file count/size limits, code generation, read metrics, atomic version switching | File formats, text normalization, tokenization, SQL dialects |
| Source | Reading source data and pinning its version | Index formats, hosts |
| Engine | Query semantics, index file formats, partitioning, client readers | Source ingestion |
| Host | File count/size limits, HTTP Range capability, storage I/O | Query types, version selection |

### Engine boundaries

- Each engine corresponds to a distinct index format and query runtime (`engine/parquet` for SDB-native Parquet indexes, `engine/pagefind` for Pagefind, etc.). Libraries that only decode files without search logic (such as `hyparquet`) remain dependencies inside an engine rather than separate engines.
- SDB-implemented tabular indexes live in `engine/parquet` so they share DuckDB build pipelines and Parquet client readers.
- For exact key lookups on large, frequently updated tables in object storage (such as R2), `engine/sstable` (experimental) writes sorted, compressed blocks into a single file instead of thousands of small Parquet partitions—dramatically reducing write operations per update at the cost of a slightly heavier cold start and requiring HTTP Range support. See [Engine comparison](../guides/engines.md#exact-lookup-parquet-vs-sstable) for trade-offs.

### Text search and language processing

- `contains()` and `inverted()` use character bigrams or trigrams rather than morphological analysis, because proper nouns and addresses often contain out-of-dictionary terms that morphological splitters break.
- For Japanese articles and prose, use `engine/pagefind` (with `japanese()`).
- In `inverted()`, the engine resolves tokens and candidate rows while the application controls scoring and ranking. In `contains()`, semantics are unambiguous so the engine returns final matches directly.
- Filtering always runs before `limit` so constrained queries do not miss valid rows.
- Language processors are passed as engine options rather than built into the core. Normalization functions run identically at build and query time, while dictionary-based processing runs only at build time so dictionaries are never bundled into the client.

### Presets

A `preset` bundles `source` and `engine` defaults into a `ConfigPlugin` added under `plugins`. User-specified settings always take precedence (merged table-by-table for `indexes`), and conflicting settings across two plugins fail at build time so behavior never depends on plugin order.

### Source layout

| Directory | Contents |
|---|---|
| `src/core/` | Core pipeline, validation, codegen, versioning |
| `src/cli/` | CLI commands |
| `src/plugins/<kind>/<name>/` | Built-in `source`, `engine`, and `host` plugins (matching `static-db-builder/<kind>/<name>`) |
| `src/preset/` | Built-in config presets |
| Top level of `src/` | Public entry points wiring core and built-in plugins |

- `source`, `engine`, and `host` plugins depend only on `src/core/`, never on each other; `src/core/` does not import plugins. Only presets import multiple plugins.
- All modules outside `package.json` `sideEffects` must remain side-effect-free so bundlers tree-shake unused engines and hosts out of client apps.
- During checks and benchmarks, plugins read files through core adapters so read counts, bytes read, and round trips are measured uniformly.

## Automatic layout and optimization

During `sdb build`, SDB calculates partitioning deterministically from source size and host limits—no candidate search happens during normal builds, so identical inputs produce identical indexes.

When you want to tune layout for a specific query mix or update frequency, SDB provides two measurement tools (neither modifies `sdb.config.ts` automatically):

| Command | Compares |
|---|---|
| `sdb benchmark` | Candidate configurations written by the user |
| `sdb optimize` | Result-preserving candidates generated by engines via `alternatives` |

Key design points of `sdb optimize`:

- **Workload-based evaluation**: Compares application-level operations weighted by frequency, plus update frequency and storage pricing, rather than isolated searches—capturing shared cold-start costs (such as a `prefix` file list) and monthly write costs.
- **Actual builds and equivalence checks**: Each candidate is built and measured with the same harness as `sdb benchmark`. Any candidate whose query results differ from the baseline is rejected.
- **Cross-engine candidates**: Engines annotate search settings with `returns` so engines with identical result semantics (currently `exact()` in `engine/parquet` and `engine/sstable`) can compete automatically.
- **Bounded search**: Uses iterative greedy improvement plus a combined multi-index candidate (accounting for shared `maxFiles` budgets) instead of exhaustive search.

Current limitations: `sdb optimize` evaluates cold-client latency (not warm-cache reuse or per-file cache hit rates), builds every candidate before scoring, and only covers result-preserving layout changes.

## Deployment and versioning

SDB uploads index files to the configured `host` and switches the active version atomically. A `host` plugin only implements file read, write, list, and delete; the core enforces the same deployment sequence across all hosts:

1. Build, validate, and compare the new index against the currently published version.
2. Upload missing files to a content-addressed build folder (`builds/<content hash>/`).
3. Verify file counts/sizes and execute `check` queries against the uploaded files.
4. Write the version record (`versions/<contract hash>/<content hash>.json`); versions without a record are treated as incomplete uploads.
5. Atomically update the active pointer (`current/<contract hash>.json`).

`sdb versions upload` runs steps 2–4; `sdb versions deploy` and rollbacks run only step 5.

### Contracts and concurrency safety

- **One pointer per contract**: Changing search settings or column types produces a new contract hash and writes a separate `current/<contract hash>.json` file, so already-deployed apps continue reading their compatible index uninterrupted until the app itself is redeployed.
- **Optimistic concurrency**: Step 5 uses conditional writes (`If-Match` on S3/R2, generation match on GCS) so a slow build can never overwrite a newer deploy. Hosts without conditional writes are not supported.
- **Regression gating**: When `check.compare` exceeds read/round-trip thresholds, SDB completes the upload but skips step 5 so you can inspect the diff and switch manually without rebuilding.
- **Server-side caching**: In search APIs, call `createClient()` per request with a shared `memory` `Map`. The active pointer is refreshed periodically; if a refresh fails, cached data continues serving requests. Because runtimes like Cloudflare Workers do not allow sharing in-flight I/O across requests, only completed reads are shared.
- **Version retention**: Deploys never delete old versions. `sdb versions prune` marks version records before deleting underlying files so no client can switch to a partially deleted version, and never deletes an active version.
- **Minimal host dependencies**: SDB reads credentials from environment variables and talks directly to cloud storage APIs without bundling cloud vendor SDKs. Because build paths are immutable and only `current/` uses `no-cache`, switching versions requires no CDN cache purges.

## Checks

- Every build validates host file count/size limits, column types, and written artifacts.
- `check.expect` asserts required query results; `check.compare` tracks read count, bytes read, and round-trip regressions against the published index.
- Unknown keys in `check` fail the build so typos never silently disable checks.
