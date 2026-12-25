---
description: Build an index from a script, count and compare reads, and check the files of an index.
sidebar:
  order: 7
---

# Build and check from scripts

`sdb build`, [`check`](../guide/check.md), and [`sdb benchmark`](../guide/benchmark.md) cover most needs. Use the functions on this page when you build as part of another script, or write your own checks. They run on Node.js, not in your app.

## Build from a script

`buildProject()` does the same as `sdb build`.

```ts
// build.ts
import { buildProject } from "static-db-builder/build"
import config from "./sdb.config.ts"

const { count, bytes, output } = await buildProject(config)
console.log(`${count} files, ${bytes} bytes, ${output}`)
```

- Paths in the config start from the current directory of the process, not from the config file.
- `buildProject(config, { update: true })` is the same as `sdb build --update`.
- It throws when the build or `check` fails, and keeps the previous index.
- It does not upload anything. Run `sdb deploy` for that.
- It takes a config with column names. For columns declared in code, use [`build()`](internals.md#sdb-build-and-build).

The main fields of the result:

| Field | Description |
|---|---|
| `count`, `bytes` | Number of files and their total size, including the manifest |
| `output` | Path of the generated TypeScript file |
| `limits` | The limits that were applied |
| `fileBudget` | How the files were shared out. See [Check the file budget](internals.md#check-the-file-budget) |
| `engines` | What each engine reports about its files, by engine name |
| `passes` | Measurements of the build, such as `files`, `maxFile` (size of the largest file), and `seconds` |

## Count and compare reads

`static-db-builder/check` has the functions that `check` and `sdb benchmark` use. `waves()` runs a search and counts its reads and round trips. `check()` compares two sets of counts and throws when the second is worse.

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

Pass every read through `fetchFile`, the third argument of the function you give to `waves()`. Reads that start together count as one stage, whatever order they finish in, so `stages` is the number of round trips and does not depend on the speed of the disk or network. The example includes the read of the manifest. `waves()` does not count bytes.

The first two arguments of the function read rows by path with the loader you pass as the second argument of `waves()`. Use them for a reader of your own that is not a client: `read` reads each path once, and `uncached` reads it every time. The optional third argument of `waves()` reads byte ranges for both, and the fourth is an array that receives the number of reads of each stage.

A `Sample` holds the counts of one query:

| Field | Description |
|---|---|
| `answer` | The result as text. It cannot be empty |
| `stages`, `reads`, `bytes` | Round trips, number of reads, and bytes read |
| `weight` | How often the query runs compared with the others, for `check()` and `checkReads()`. Default: 1 |
| `byStage` | Number of reads in each stage. Only `checkPrefix()` needs it |

Each function below takes the samples of the previous index and those of the new one, in the same order, and throws when a condition does not hold. All of them require the same answers.

| Function | Passes when |
|---|---|
| `check(before, after, growth)` | No query has more round trips, and the total reads and bytes, multiplied by `weight`, grow by at most `growth`. Default: `0.05` (5%) |
| `checkReads(before, after, sentinels, growth)` | `check()` passes for all queries together and for each query whose index is in `sentinels`, and no query has more than twice the reads |
| `checkExact(before, after)` | The total and the 95th percentile of bytes, reads, and round trips do not grow |
| `checkPrefix(before, after)` | The total and the 95th percentile of bytes and round trips do not grow. A query may have more reads only if they run in parallel and it reads fewer bytes |

## Check the files of an index

`static-db-builder/audit` checks an index folder without searching it. The build uses the same functions for the limits of the host.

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
| `scan(folder, manifest, inspect, expected)` | Reads every file in the folder except the manifest. `inventory` of the result is a `Map` from path to SHA-256. `finish(text)` adds the manifest and returns `files`, `bytes`, `maxFile`, `maxSkew`, and `parts` |
| `enforce({ files, maxFile }, limits)` | Throws when the number of files or the largest file is over `limits`, whose type is `Limits` |
| `compare(a, b)` | Throws when two inventories do not have the same files with the same content |

- `inspect(name, data)` is called for each file. Throw to reject the file. Return the name of a group to get the size and number of its files in `parts`, or `null` to leave it out. `maxSkew` is the largest file of a group divided by the average file, for the most uneven group.
- `finish()` adds the manifest to `inventory` too, so call `compare()` first, or call `finish()` on both.
- `expected` is optional. It lists files by path with their size in bytes. These files are not passed to `inspect`, and `scan()` throws when one is missing or has another size.
