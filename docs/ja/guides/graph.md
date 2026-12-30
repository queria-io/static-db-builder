---
description: グラフの辺をテーブルに格納し、exact() と many() で複数ホップ先まで探索する方法。
sidebar:
  order: 8
---

# グラフ探索

グラフとは、会社と株主やページ間のリンクのように、対象を**頂点**、それらの関係を**辺**として表したデータ構造です。このガイドでは、グラフを辺のテーブルとしてインデックス化し、ホップ単位で探索する方法を説明します。

1 本の辺を 1 行とするテーブルを用意し、始点の頂点を `source` 列、終点の頂点を `target` 列に入れます。無向グラフとして両方向にたどる場合は、向きごとに 1 行ずつ格納してください。

`sdb.config.ts` で `source` 列に `exact()` の検索インデックスを定義します。

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/sstable"

indexes: { edges: { from: exact("source") } },
```

アプリ側では、`many()` を使って 1 ホップずつ探索範囲を広げます。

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

const neighbors = await db.edges.from("a") // 頂点 "a" から出る辺
const near = await within("a", 2)          // 2 ホップ以内で到達できるすべての頂点
```

`many()` は現在のフロンティアに含まれる複数の頂点を 1 回の呼び出しでまとめて取得するため、頂点数が増えても 1 ホップあたりの待機は 1 ラウンドで済みます。

- **次数の高い頂点（ハブ）に注意**: 多数の辺を持つ頂点を経由すると、ホップを重ねるごとに候補頂点数が急増します。最大ホップ数に上限を設けるか、辺が多すぎる頂点を除外してください。
- **エンジンの選択**: 例で使っている `engine/sstable`（試験中）は HTTP Range リクエスト対応の配信先が必要ですが、大規模なグラフでも 1 ファイルにまとめられるため更新時の書き込み回数を抑えられます。HTTP Range 非対応の静的ホスティングで動かす場合や小規模なグラフでは、`engine/parquet` の `exact()` でもまったく同じコードで動作します。

## 向いていないデータ

ホップごとにネットワークのラウンドトリップが発生するため、道路網のように何百ホップもたどる深い経路探索には適していません。道路の経路探索には、近隣の道路データをタイル単位でまとめて読み込む [Routes](https://github.com/queria-io/routes) を使ってください（Routes は SDB の `engine/pmtiles` を利用しています）。
