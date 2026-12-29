---
description: Build an index from a script, count and compare reads, and check the files of an index.
sidebar:
  order: 7
---

# Build and check API

Use these functions when you build as part of another script, or write your own checks. They run on Node.js. Usually, use `sdb build`, [`check`](../guides/check.md), and [`sdb benchmark`](../guides/benchmark.md) instead.

## Build from a script

`buildProject()` does the same as `sdb build`.

```ts
// build.ts
import { buildProject } from "static-db-builder/build"
import config from "./sdb.config.ts"

const { count, bytes, output } = await buildProject(config)
console.log(`${count} files, ${bytes} bytes, ${output}`)
```

- Relative paths in the config start from the folder where you run the script.
- `buildProject(config, { update: true })` is the same as `sdb build --update`.
- It throws when the build or `check` fails. The previous index stays.
- It does not upload anything. Run `sdb deploy` for that.
- For a config that declares columns in code, use [`build()`](internals.md#sdb-build-and-build) instead.

The main fields of the result:

| Field | Description |
|---|---|
| `count`, `bytes` | Number of files and their total size, including the manifest |
| `output` | Path of the generated TypeScript file |
| `limits` | Limits on the number and size of files |
| `fileBudget` | How many files were used, and for what. See [Check the file budget](internals.md#check-the-file-budget) |
| `engines` | Information about the files of each engine |
| `passes` | Values measured during the build, such as `files`, `maxFile` (size of the largest file), and `seconds` |

## Count and compare reads

You can run the same searches on two indexes, and check that the new one does not read more. Use the functions of `static-db-builder/check`.

- `waves()` runs a search, and counts its reads and round trips.
- `check()` compares the results of the two indexes, and throws when the new one is worse.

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

- Always read files through `fetchFile`. Other reads are not counted.
- Reads that start together count as one round trip. This number (`stages`) does not depend on the speed of the disk or the network.
- In this example, the numbers include the read of the manifest.
- `waves()` does not count bytes, so the example adds them up in `onRead`.

You can also count the reads of your own code, without `createClient`. Pass a function that takes a path and returns rows as the second argument of `waves()`. The function in the first argument receives it as `read` and `uncached`. `read` reads the same path only once, and `uncached` reads it every time. There are two optional arguments: the third is a function that reads part of a file, and the fourth is an array that receives the number of reads in each round trip.

A `Sample` is the result of one search.

| Field | Description |
|---|---|
| `answer` | The result as text. It cannot be empty |
| `stages`, `reads`, `bytes` | Round trips, number of reads, and bytes read |
| `weight` | How many times more often this search is used than the others, for `check()` and `checkReads()`. Default: 1 |
| `byStage` | Number of reads in each round trip. Only `checkPrefix()` needs it |

These functions compare the results. Pass the results of the previous index and of the new one, in the same order. They throw when any search result is different, or when these conditions are not met.

| Function | Conditions |
|---|---|
| `check(before, after, growth)` | No search takes more round trips. The totals of reads and bytes, multiplied by `weight`, grow by at most `growth`. Default of `growth`: `0.05` (5%) |
| `checkReads(before, after, sentinels, growth)` | The conditions of `check()` are met for all searches together, and for each search whose number is in `sentinels`. No search has more than twice the reads |
| `checkExact(before, after)` | The total and the 95th percentile of bytes, reads, and round trips do not grow |
| `checkPrefix(before, after)` | The total and the 95th percentile of bytes and round trips do not grow. A search may have more reads only if they run in parallel and it reads fewer bytes |

## Check the files of an index

With the functions of `static-db-builder/audit`, you can check the number, size, and contents of the files in an index folder.

```ts
import { readFileSync } from "node:fs"
import { compare, enforce, scan } from "static-db-builder/audit"

const folder = "./public/sdb"
const found = scan(folder, "manifest.json", () => null)

// Throws when two builds of the same data differ
compare(found.inventory, scan("./second/sdb", "manifest.json", () => null).inventory)

// Throws when the index is over the limits
const { files, bytes, maxFile } = found.finish(readFileSync(folder + "/manifest.json", "utf8"))
enforce({ files, maxFile }, { maxFiles: 20_000, maxFile: 25 * 1024 ** 2 })
```

| Function | Description |
|---|---|
| `scan(folder, manifest, inspect, expected)` | Reads every file in the folder except the manifest. `inventory` of the result is a `Map` of paths and SHA-256 values. Pass the contents of the manifest to `finish(text)` to get `files`, `bytes`, `maxFile`, `maxSkew`, and `parts` |
| `enforce({ files, maxFile }, limits)` | Throws when the number of files or the largest file is over `limits`, whose type is `Limits` |
| `compare(a, b)` | Throws when two inventories do not have the same files with the same content |

- `inspect(name, data)` is a function that checks one file at a time. Throw for a file with a problem. If you return the name of a group, `parts` shows the size and number of files in each group. Return `null` to leave a file out of `parts`. It still counts in `files`, `bytes`, and `maxFile`.
- `maxSkew` says how many times larger than the average the largest file of a group is. With several groups, it is the highest value.
- After you call `finish()`, `inventory` also has the manifest. Call `compare()` before `finish()` on both, or after `finish()` on both.
- In `expected`, write the size in bytes for each path. `scan()` throws when a file is missing or has another size. These files are not passed to `inspect`. Optional.

## Incremental substring search

Use `buildIncrementalContains` for a small set of changes to a local Parquet table. This experimental Node.js API builds a bundled site. Keep the first snapshot and supply the complete latest table on each run.

```ts
import { buildIncrementalContains } from "static-db-builder/incremental"

const result = await buildIncrementalContains({
  base: "./first.parquet",
  current: "./latest.parquet",
  directory: "./catalog",
  key: "id",
  column: "title",
})
console.log(result.added, result.updated, result.deleted, result.bytes)
```

On the first run you can use the same file for both snapshots. Use a dedicated directory with one writer. Both files must have the same ordered columns and types. Use a unique non-null VARCHAR, INTEGER or BIGINT key and a VARCHAR search column. A missing key means deletion. A change to any column replaces the whole row. Changing a key counts as deleting and inserting.

Serve the contents of `catalog/public` at `/catalog/`. Bundle the generated TypeScript with the app (enable `allowImportingTsExtensions` for type checking).

```ts
import { openSearch } from "./catalog/search.ts"

const find = await openSearch("/catalog/")
const rows = await find("map")
```

The search returns all matching rows in unspecified order, with the default case-sensitive two-character minimum of `contains`. Sort and limit after searching. Keep the returned function for subsequent searches.

Both snapshots are scanned on each run. SDB reuses the base index and builds a single cumulative index for new and changed rows. The client also reads the keys to hide from the base. A missing file can fail the search. There is no fallback to obsolete results. The result counts are relative to the base. `output` names the generated entry point and `bytes` counts newly built index output. Repeating the same inputs reuses the files.

Upload the referenced folders before switching the app. Only serve the index files, never the build directory. Old rows, including deleted rows, remain readable in old files. For erasure, rebuild from the latest snapshot in a fresh directory, retire old copies and invalidate caches. Rebase this way when the cumulative changes grow large. Keep files needed by older clients for as long as those clients must work. The helper does not deploy or prune files.

The generated module calls `combineContains(key, original, changes, removed)` from `static-db-builder/engine/parquet/client`. The two search functions return complete matches. The optional `removed` function returns rows with the keys of every replaced or deleted base row, regardless of the query. Its result is shared by searches on that client. Pass `undefined` for `changes` for a deletion-only update.
