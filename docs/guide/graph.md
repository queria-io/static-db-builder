---
description: Follow the links in a table of nodes and links with exact() and many().
sidebar:
  order: 12
---

# Traverse a graph

This guide shows how to follow the links of a graph, such as companies and their shareholders, or pages and their references. SDB has no separate engine for graphs. A table with one row for each link and an `exact()` search on the node that the link starts from is enough for graphs where the answer is a few steps away.

Put one row for each link in a table, with the node it starts from and the node it leads to. When a link works in both directions, add a row for each direction.

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/sstable"

indexes: { links: { from: exact("source") } },
```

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

- Looking up the links of one node is one read. `many()` looks up the links of every node of a step together, so each step takes one round trip, regardless of how many nodes it has.
- To find the shortest path between two nodes, search from both ends in turn until the two sides meet, and keep the node that each node was reached from.
- The examples use `exact()` of `engine/sstable`, which is experimental. It keeps all links in one file and has no limit on the number of links of one node. `exact()` of `engine/parquet` works the same way when every node has few links.
- The number of nodes grows quickly with each step when some nodes have many links. Stop after a fixed number of steps, or leave out such nodes.
- This does not fit graphs where a path has hundreds of steps, such as a road network, because each step is a round trip. Store such a graph so that nodes near each other are read together. [Routes](https://github.com/queria-io/routes) does this with tiles served by `engine/pmtiles`.

In a graph of about 100,000 links between companies and their shareholders, the links of one node were one read of 23 to 50 KiB. Every node within two steps of a company, about 2,000 nodes, took two round trips and 371 KiB. The shortest path between two companies took two or three round trips.
