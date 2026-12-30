---
description: Programmatic APIs to build indexes from scripts, measure and compare reads, and audit output files.
sidebar:
  order: 8
---

# Build and check API

Use these Node.js APIs to invoke builds from custom scripts or write custom verification checks. For standard workflows, use `sdb build`, [`check`](../guides/check.md), and [`sdb benchmark`](../guides/benchmark.md).

## Build from a script

`buildProject()` runs the same build pipeline as `sdb build`.

```ts
// build.ts
import { buildProject } from "static-db-builder/build"
import config from "./sdb.config.ts"

const { count, bytes, output } = await buildProject(config)
console.log(`${count} files, ${bytes} bytes, ${output}`)
```

- Relative paths in `config` resolve from the current working directory.
- `buildProject(config, { update: true })` matches `sdb build --update`.
- Throws if the build or `check` fails, leaving the previous index intact.
- Does not upload files; use `sdb deploy` for publishing.
- For configs using [manual schema declarations](internals.md#declare-columns-in-code), use [`build()`](internals.md#sdb-build-and-build) instead.

Key fields in the return value:

| Field | Description |
|---|---|
| `count`, `bytes` | Total file count and byte size, including the manifest |
| `output` | Path of the generated TypeScript file |
| `limits` | Effective file-count and file-size limits |
| `fileBudget` | Breakdown of file usage against the host budget. See [Check the file budget](internals.md#check-the-file-budget) |
| `engines` | Per-engine file metadata |
| `passes` | Measurements recorded during the build (`files`, `maxFile`, `seconds`, etc.) |

## Count and compare reads

`static-db-builder/check` measures query round trips and read counts across two indexes and verifies that changes do not regress read efficiency:

- `waves()` executes a query and counts its reads and round trips (`stages`).
- `check()` compares samples from two indexes and throws if results differ or reads regress.

```ts
import { readFile } from "node:fs/promises"
import { check, waves, type Sample } from "static-db-builder/check"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

async function measure(folder: string, id: number): Promise<Sample> {
  let bytes = 0
  const { answer, stages, reads } = await waves(
    async (_read, _uncached, fetchFile) => {
      const db = await createClient(search, {
        files: (path) =>
          fetchFile(async () => new Uint8Array(await readFile(`${folder}/${path}`)).buffer),
        onRead: (_path, size) => (bytes += size),
      })
      return JSON.stringify(await db.items.byId(id))
    },
    async () => [],
  )
  return { answer, stages, reads, bytes }
}

const before = [await measure("./previous", 1), await measure("./previous", 2)]
const after = [await measure("./public", 1), await measure("./public", 2)]
check(before, after)
```

- Route all file reads through `fetchFile`; reads outside it are not counted.
- Reads started concurrently count as a single round trip (`stages`), making the metric independent of disk or network latency.
- In this example, manifest reads are included in the counts.
- `waves()` does not track byte sizes, so accumulate them via `onRead`.

For custom readers (without `createClient`), `waves()` accepts a row loader, an optional range reader, and an optional array to record per-stage read counts:

```ts
function waves<T>(
  run: (
    read: <V>(path: string) => Promise<V[]>,      // deduplicates reads by path
    uncached: <V>(path: string) => Promise<V[]>,  // reads every time
    fetchFile: <V>(task: () => Promise<V>) => Promise<V>,
  ) => Promise<T>,
  load: <V>(path: string, stage: number) => Promise<V[]>,
  range?: (path: string, offset: number, length: number) => Promise<ArrayBuffer>,
  trace?: number[],
): Promise<{ answer: T; stages: number; reads: number }>
```

### `Sample` and comparison helpers

Each `Sample` captures one query run:

| Field | Description |
|---|---|
| `answer` | Non-empty string representation of the query result |
| `stages`, `reads`, `bytes` | Round trips, read count, and bytes transferred |
| `weight` | Optional relative query frequency weight used by `check()` and `checkReads()`. Default: `1` |
| `byStage` | Per-stage read counts (advanced; used only by `checkPrefix()`) |

Pass paired `before` and `after` sample arrays in the same order. Each helper throws if any `answer` differs or if its threshold fails:

| Function | Conditions |
|---|---|
| `check(before, after, growth)` | No query adds round trips; weighted totals of `reads` and `bytes` grow by at most `growth` (default: `0.05`, i.e., 5%) |
| `checkReads(before, after, sentinels, growth)` | *Advanced / engine testing.* Enforces `check()` globally and individually for sample indices listed in `sentinels`, and caps per-query read count at 2× |
| `checkExact(before, after)` | *Advanced / engine testing.* Total and 95th percentile of `bytes`, `reads`, and `stages` must not grow |
| `checkPrefix(before, after)` | *Advanced / engine testing.* Total and 95th percentile of `bytes` and `stages` must not grow; extra `reads` are allowed only when issued in parallel while reducing `bytes` |

## Check the files of an index

`static-db-builder/audit` verifies file counts, sizes, and deterministic output in an index directory.

```ts
import { readFileSync } from "node:fs"
import { compare, enforce, scan } from "static-db-builder/audit"

const folder = "./public/sdb"
const found = scan(folder, "manifest.json", () => null)

// Throws if two builds of the same data differ
compare(found.inventory, scan("./second/sdb", "manifest.json", () => null).inventory)

// Throws if the index exceeds limits
const { files, bytes, maxFile } = found.finish(readFileSync(folder + "/manifest.json", "utf8"))
enforce({ files, maxFile }, { maxFiles: 20_000, maxFile: 25 * 1024 ** 2 })
```

| Function | Description |
|---|---|
| `scan(folder, manifest, inspect, expected)` | Hashes every file in `folder` except `manifest` into `inventory` (`Map<string, string>` of SHA-256 digests). Calling `finish(text)` with the manifest contents returns `{ files, bytes, maxFile, maxSkew, parts }` |
| `enforce({ files, maxFile }, limits)` | Throws if file count or max file size exceeds `limits` (type `Limits`) |
| `compare(a, b)` | Throws if two inventories differ in file paths or contents |

- `inspect(name, data)` validates each file and returns either a group name (aggregated in `parts`) or `null` (omitted from `parts`, still counted in `files`, `bytes`, and `maxFile`).
- `maxSkew` (*advanced / engine testing*) reports the highest ratio of largest-file size to group average across all groups.
- Calling `finish()` adds the manifest to `inventory`; call `compare()` consistently either before or after `finish()` on both scans.
- Optional `expected` maps file paths to expected byte sizes; `scan()` verifies them directly without passing those files to `inspect`.
