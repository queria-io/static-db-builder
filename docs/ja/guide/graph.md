---
description: 会社と株主のようなつながりを、テーブルに入れて順にたどる方法。
sidebar:
  order: 12
---

# グラフをたどる

会社と株主、ページとリンク先のような「つながり」を順にたどる方法を説明します。このようなデータをグラフと呼びます。

つながり 1 つを 1 行にしたテーブルを用意します。`source` 列につながりの元、`target` 列につながりの先を入れます。両方向にたどるときは、向きごとに 1 行ずつ入れます。

`source` で検索できるように、設定に `exact()` を書きます。

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/sstable"

indexes: { links: { from: exact("source") } },
```

アプリでは、1 段階ずつ、つながりの先を検索します。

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

`many()` は、複数の値をまとめて検索します。1 段階に何件あっても、待つのは 1 回分です。

- つながりの多い会社などがあると、段階を進むごとに件数が急に増えます。段階の数を決めて止めるか、つながりの多いものを除いてください。
- 2 つのものをつなぐ最短の経路は、両端から交互にたどり、同じものに行き着いたところで止めると求められます。どこから来たかを記録しておきます。
- 例の `engine/sstable` は試験中です。つながりが多くても 1 つのファイルにまとめます。1 件ごとのつながりが少ないデータでは、`engine/parquet` の `exact()` も同じように使えます。

## 読む量の例

会社と株主のつながり約 10 万件で測った結果です。

| 検索 | 読む量 |
|---|---|
| 1 社のつながり | 1 回の読み取りで 23〜50 KiB |
| 1 社から 2 段階以内のすべて（約 2,000 件） | 2 段階で 371 KiB |
| 2 社をつなぐ最短の経路 | 2〜3 段階 |

## 向いていないデータ

道路網のように、経路が何百段階にもなるデータには向きません。段階ごとに待ち時間がかかるためです。道路の経路には、近くの道路をまとめて読む [Routes](https://github.com/queria-io/routes) を使ってください。Routes は、SDB の `engine/pmtiles` を使っています。
