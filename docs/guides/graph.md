---
description: Store graph edges in a table and traverse multi-hop neighborhoods using exact() and many().
sidebar:
  order: 8
---

# Graph traversal

A graph models entities as **nodes** and the connections between them as **edges**—such as companies and their shareholders, or web pages and outbound links. This guide shows how to store a graph as an edge table and traverse it hop by hop.

Prepare a table with one row per edge, with `source` as the origin node and `target` as the destination node. To traverse an undirected graph in both directions, include two rows per edge (one in each direction).

Create an `exact()` index on `source` in `sdb.config.ts`:

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/sstable"

indexes: { edges: { from: exact("source") } },
```

In your app, expand the frontier one hop at a time using `many()`:

```ts
const step = async (seen: Set<string>, frontier: string[]) => {
  const rows = await db.edges.from.many(frontier)
  return [...new Set(rows.map((row) => row.target))].filter((node) => !seen.has(node))
}

const within = async (start: string, hops: number, seen = new Set([start]), frontier = [start]): Promise<Set<string>> => {
  if (hops === 0 || frontier.length === 0) return seen
  const next = await step(seen, frontier)
  return within(start, hops - 1, new Set([...seen, ...next]), next)
}

const neighbors = await db.edges.from("a") // outgoing edges from node "a"
const near = await within("a", 2)          // all nodes reachable within 2 hops
```

`many()` batches lookups for every node in the current frontier into a single call, so each hop incurs only one round of reads regardless of frontier size.

- **Guard against high-degree hubs**: If a node has thousands of outgoing edges, the frontier can grow exponentially across hops. Cap the maximum number of hops or filter out high-degree hub nodes.
- **Choosing an engine**: `engine/sstable` (experimental) requires hosting that supports HTTP Range requests and packs all edges into a single file, keeping write counts low for large or frequently updated graphs. If you need compatibility with any static host—or have a smaller graph—`exact()` from `engine/parquet` works identically.

## When not to use this pattern

Hop-by-hop traversal incurs a network round trip per hop, making it unsuitable for deep paths spanning hundreds of hops (such as road networks). For road routing, use [Routes](https://github.com/queria-io/routes), which bundles nearby road segments into spatial tiles served by SDB's `engine/pmtiles`.
