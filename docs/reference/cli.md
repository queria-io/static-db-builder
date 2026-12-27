---
description: List of sdb commands and options.
sidebar:
  order: 4
---

# CLI

Run `npx sdb <command>` in the folder that contains `sdb.config.ts`.

| Command | What it does |
|---|---|
| `sdb build` | Builds the index and `sdb.generated.ts`. If the config has `check`, runs it before switching to the new index |
| `sdb check` | Runs the searches in `check` again on the index you already have |
| `sdb benchmark [name]` | Compares the candidates in `benchmarks/<name>.bench.ts`. Without a name, runs all of them |
| `sdb optimize [name]` | Measures settings that return the same results for the workload in `workloads/<name>.workload.ts`, and suggests the best ones. Without a name, runs all of them |
| `sdb deploy` | Builds, uploads, checks, and switches to the new version |
| `sdb versions upload` | Builds, uploads, and checks. The version in use does not change |
| `sdb versions deploy <id>` | Switches to an uploaded version. Also used to go back to an earlier version |
| `sdb versions compare <id> [<id>]` | Runs the queries in `check.compare` on the version in use and another version, or on two versions, and shows the answers that changed and the amount read |
| `sdb versions list` | Lists the uploaded versions, newest first |
| `sdb versions prune --keep <n>` | Deletes earlier versions, except the newest `n` and the versions in use |
| `sdb --help` | Prints the list of commands. `sdb <command> --help` prints the usage of one command |
| `sdb --version` | Prints the version of static-db-builder |

| Option | Commands | What it does |
|---|---|---|
| `--update` | `build`, `deploy`, `versions upload` | Accepts changes in column types or search rules, and for `deploy` and `versions upload` also an index that the current app cannot read. Regenerates the code. See [Column types](config.md#column-types) |
| `--save` | `benchmark`, `optimize` | Writes the results to `benchmarks/<name>.result.json` or `workloads/<name>.result.json` |
| `--open` | `benchmark` | Opens the comparison in a browser |

- `sdb versions list`, `sdb versions deploy`, and `sdb versions prune` do not read the source data, so you can go back to an earlier version without it. `sdb versions compare` does not read the rows of the source either, but needs the searches and `check.compare` in the config.
- With a config that [declares columns in code](internals.md#declare-columns-in-code), only `sdb build` and `sdb check` are available, without `--update`.
- For details, see [Check search results](../guide/check.md), [Compare search settings](../guide/benchmark.md), [Find better settings for your workload](../guide/optimize.md), and [Deploy and switch versions](../guide/deploy.md).
