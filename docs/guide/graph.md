---
description: Put links, such as companies and their shareholders, in a table and follow them step by step.
sidebar:
  order: 12
---

# Traverse a graph

This guide shows how to follow links, such as companies and their shareholders, or pages and the pages they link to. Data like this is called a graph.

Prepare a table with one row for each link. The `source` column holds where the link starts, and the `target` column holds where it leads. To follow links in both directions, add a row for each direction.

Write `exact()` in the config, so that you can search by `source`.

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/sstable"

indexes: { links: { from: exact("source") } },
```

The app looks up where the links lead, one step at a time.

```ts
const step = async (seen: Set<string>, frontier: string[]) => {
  const rows = await db.links.from.many(frontier)
  return [...new Set(rows.map((row) => row.target))].filter((node) => !seen.has(node))
}

const within = async (start: string, hops: number, seen = new Set([start]), frontier = [start]): Promise<Set<string>> => {
  if (hops === 0 || frontier.length === 0) return seen
  const next = await step(seen, frontier)
  return within(start, hops - 1, new Set([...seen, ...next]), next)
}

const neighbors = await db.links.from("a")  // the links that start from one node
const near = await within("a", 2)           // every node within two steps
```

`many()` looks up several values together. However many there are in a step, you wait only once.

- When some items have many links, the number of items grows quickly with each step. Stop after a fixed number of steps, or leave out the items with many links.
- To find the shortest path between two items, follow the links from both ends in turn, and stop when they reach the same item. Record where each item was reached from.
- `engine/sstable` in the example is experimental. It keeps all links in one file, even when there are many. When each item has few links, `exact()` of `engine/parquet` works the same way.

## Example of the amount read

These were measured on about 100,000 links between companies and their shareholders.

| Search | Amount read |
|---|---|
| Links of one company | 23 to 50 KiB in one read |
| Everything within two steps of a company (about 2,000 items) | 371 KiB in two steps |
| Shortest path between two companies | Two or three steps |

## Data that does not fit

This does not suit data where a path has hundreds of steps, such as a road network, because you wait at every step. For routes on roads, use [Routes](https://github.com/queria-io/routes), which reads nearby roads together. It uses `engine/pmtiles` of SDB.
