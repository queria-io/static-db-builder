---
description: List of sdb commands and options.
sidebar:
  order: 4
---

# CLI

Run `npx sdb <command>` in the folder that contains `sdb.config.ts`.

| Command | What it does |
|---|---|
| `sdb init <folder>` | Makes a search page with sample data in a new folder. Outside a project, run it with `npx static-db-builder init <folder>` |
| `sdb build` | Builds the index and `sdb.generated.ts`. If the config has `check`, runs it before replacing the index |
| `sdb check` | Runs only the checks in `check`, on the index you already have |
| `sdb benchmark [name]` | Compares the settings in `benchmarks/<name>.bench.ts`. Without a name, runs every file |
| `sdb optimize [name]` | Looks for faster or cheaper settings for the workload in `workloads/<name>.workload.ts`. Without a name, runs every file |
| `sdb deploy` | Builds the index, uploads and checks it, and switches to the new version |
| `sdb versions upload` | Builds the index, uploads and checks it. Does not switch |
| `sdb versions deploy <id>` | Switches to an uploaded version. Also used to go back to an earlier version |
| `sdb versions compare <id> [<id>]` | Runs the queries in `check.compare` on two versions, and shows the different results and the amount read. With one ID, compares it with the version in use |
| `sdb versions list` | Lists the uploaded versions, newest first |
| `sdb versions prune --keep <n>` | Deletes old versions. Keeps the newest `n` and the versions in use |
| `sdb --help` | Prints the list of commands. `sdb <command> --help` prints the usage of one command |
| `sdb --version` | Prints the version of static-db-builder |

| Option | Commands | What it does |
|---|---|---|
| `--update` | `build`, `deploy`, `versions upload` | Continues when column types or the rules of Japanese search have changed, and generates `sdb.generated.ts` again. With `deploy` and `versions upload`, also continues when the app in use can no longer read the index. See [Column types](config.md#column-types) |
| `--save` | `benchmark`, `optimize` | Writes the results to `benchmarks/<name>.result.json` or `workloads/<name>.result.json` |
| `--open` | `benchmark` | Opens the comparison in a browser |

- `sdb versions list`, `sdb versions deploy`, and `sdb versions prune` work without the source data. `sdb versions compare` needs the searches and `check.compare` in the config.
- With a config that [declares columns in code](internals.md#declare-columns-in-code), only `sdb build` and `sdb check` are available, without `--update`.
- For details, see [Testing search results](../guides/check.md), [Benchmarks](../guides/benchmark.md), [Optimizing settings](../guides/optimize.md), and [Deployment and rollback](../guides/deploy.md).
