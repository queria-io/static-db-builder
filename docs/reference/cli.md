---
description: Reference for sdb CLI commands and options.
sidebar:
  order: 4
---

# CLI

Run `npx sdb <command>` in the directory containing `sdb.config.ts`.

| Command | Description |
|---|---|
| `sdb init <folder>` | Scaffolds a sample search app with example data in a new directory. Outside an existing project, run `npx static-db-builder init <folder>` |
| `sdb build` | Builds the index and `sdb.generated.ts`. Runs `check` before replacing the existing index if configured |
| `sdb check` | Runs `check` against the already-built index |
| `sdb benchmark [name]` | Compares configurations in `benchmarks/<name>.bench.ts` (or all benchmark files when omitted) |
| `sdb optimize [name]` | Searches for faster or cheaper index settings for `workloads/<name>.workload.ts` (or all workload files when omitted) |
| `sdb deploy` | Builds, uploads, checks, and activates a new index version |
| `sdb versions upload` | Builds, uploads, and checks a version without activating it |
| `sdb versions deploy <id>` | Switches traffic to an uploaded version (also used for rollbacks) |
| `sdb versions compare <id> [<id>]` | Runs `check.compare` queries against two versions and reports result diffs and data read. With one ID, compares against the active version |
| `sdb versions list` | Lists uploaded versions, newest first |
| `sdb versions prune --keep <n>` | Deletes old versions while retaining the newest `n` and all active versions |
| `sdb --help` | Prints available commands (`sdb <command> --help` prints help for one command) |
| `sdb --version` | Prints the `static-db-builder` version |

| Option | Commands | Description |
|---|---|---|
| `--update` | `build`, `deploy`, `versions upload` | Accepts schema changes or Japanese search rule updates and regenerates `sdb.generated.ts`. With `deploy` and `versions upload`, also permits changes incompatible with the currently deployed app. See [Column types](config.md#column-types) |
| `--save` | `benchmark`, `optimize` | Saves results to `benchmarks/<name>.result.json` or `workloads/<name>.result.json` |
| `--open` | `benchmark` | Opens the comparison report in a browser |

- `sdb versions list`, `sdb versions deploy`, and `sdb versions prune` do not require source data. `sdb versions compare` requires the index definitions and `check.compare` in `sdb.config.ts`.
- For configs using [manual schema declarations](internals.md#declare-columns-in-code), only `sdb build` and `sdb check` are supported (without `--update`).
- For workflows and examples, see [Testing search results](../guides/check.md), [Benchmarks](../guides/benchmark.md), [Optimizing settings](../guides/optimize.md), and [Deployment and rollback](../guides/deploy.md).
