---
description: exact() と many() で、頂点と辺のテーブルをたどる。
sidebar:
  order: 12
---

# グラフをたどる

このガイドでは、会社と株主、ページと参照先のようなグラフの辺をたどる方法を説明します。SDB には、グラフ専用のエンジンはありません。答えが数ステップ先にあるグラフなら、辺ごとに 1 行のテーブルと、辺の出発点の頂点で検索する `exact()` の検索で足ります。

テーブルには、辺ごとに 1 行を入れ、出発点の頂点と行き先の頂点を列にします。両方向にたどる辺は、方向ごとに 1 行ずつ入れます。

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

const neighbors = await db.links.from("a")  // 1 つの頂点から出る辺
const near = await within("a", 2)           // 2 ステップ以内のすべての頂点
```

- 1 つの頂点の辺は、1 回の読み取りで取得できます。`many()` は、1 ステップ分の頂点の辺をまとめて取得します。そのため、ステップにある頂点の数にかかわらず、1 ステップが 1 往復です。
- 2 つの頂点の間の最短の経路は、両端から交互にたどり、両側が出会うまで続けて求めます。各頂点について、どの頂点から来たかを覚えておきます。
- 例では、試験中の `engine/sstable` の `exact()` を使っています。すべての辺を 1 つのファイルに入れ、1 つの頂点の辺の数に上限がありません。どの頂点も辺が少ない場合は、`engine/parquet` の `exact()` でも同じように使えます。
- 辺の多い頂点があると、頂点の数はステップごとに急に増えます。決めたステップ数で止めるか、そのような頂点を除いてください。
- 道路網のように、経路が何百ステップにもなるグラフには向きません。1 ステップが 1 往復になるためです。そのようなグラフは、近くの頂点をまとめて読めるように保存します。[Routes](https://github.com/queria-io/routes) は、`engine/pmtiles` が配るタイルでこれを行っています。

会社と株主の間の約 10 万本の辺のグラフでは、1 つの頂点の辺は 23〜50 KiB の読み取り 1 回でした。ある会社から 2 ステップ以内のすべての頂点（約 2,000）は、2 往復、371 KiB でした。2 つの会社の間の最短の経路は、2〜3 往復でした。
