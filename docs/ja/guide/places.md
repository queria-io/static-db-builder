---
description: 緯度と経度から、その地点を含む区域や、近くの場所を検索する方法。
sidebar:
  order: 3
---

# 位置で検索する

緯度と経度を使う検索を 2 つ説明します。

- [地点を含む区域を検索する](#地点を含む区域を検索する): ある地点がどの市区町村にあるかを調べる
- [近い順に検索する](#近い順に検索する): 現在地に近い店舗を表示する

## 地点を含む区域を検索する

区域の形が入った列に `covers()` を付けます。緯度と経度を渡すと、その地点を含む区域の行を返します。

```ts
import { covers } from "static-db-builder/engine/parquet"

indexes: { areas: { at: covers("geometry") } }
```

```ts
const rows = await db.areas.at({ latitude: 35.6812, longitude: 139.7671 })
```

どの区域にも入らない地点では、空の配列を返します。区域が重なっている場所では、複数の行を返します。形の列は、結果に入りません。

形の列には、GeoJSON の `Polygon` か `MultiPolygon` を文字列で入れます。座標は、世界測地系（WGS 84）の経度、緯度の順です。DuckDB の `spatial` 拡張を使うと、`ST_AsGeoJSON(geometry)::VARCHAR` で作れます。

### 細かい動作

- 隣り合う区域の境界線の上にある地点は、どちらか一方の区域だけに含めます。
- 形の列が空欄の行と、座標のない区域は検索できません。
- 経度 180 度をまたぐ区域は、180 度で 2 つに分けた `MultiPolygon` にしてください。
- 緯度が約 ±85.05 度を超える地点には対応していません。空の配列を返します。
- 座標は、約 1 cm の単位に丸めて保存します。
- 区域は、地図のタイルと同じ格子で分けて保存し、1 回の検索で 1 つのファイルを読みます。格子の大きさは、`covers("geometry", { level: 14 })` のように 1 から 15 で指定します。既定は 15 で、東京付近では約 1 km 四方です。数を小さくすると、格子が大きくなり、1 つの格子に入る境界が増えます。

## 近い順に検索する

近い順に検索する関数は、SDB にはありません。次の方法で実現できます。

1. 地図を 0.1 度ごとのマス目に分け、店舗ごとにマス目の名前を付けておきます。
2. 検索するときは、地点に近いマス目の店舗だけを読み、距離を計算して並べ替えます。

店舗が少なく、全部の行を合わせても数百 KB なら、[`all()`](../reference/search.md) ですべて読んで並べ替えるほうが簡単です。

設定では、マス目の名前を付けた店舗のテーブルと、マス目の一覧のテーブルを作ります。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"
import { all, exact } from "static-db-builder/engine/parquet"

const cell = `floor(lat::double * 10)::integer || '/' || floor(lon::double * 10)::integer`

export default {
  source: views(csv({ list: "./shops.csv" }), {
    shops: `select ${cell} as cell, shop_id::integer as id, name, lat::double as lat, lon::double as lon from list`,
    cells: `
      select ${cell} as cell, count(*)::integer as shops,
        min(lat::double) as south, max(lat::double) as north,
        min(lon::double) as west, max(lon::double) as east
      from list group by all`,
  }),
  indexes: { shops: { byCell: exact("cell") }, cells: { all: all() } },
}
```

アプリは、最初にマス目の一覧を読みます。次に、近い 20 件が入っている可能性のあるマス目を選び、その店舗だけを読みます。

```ts
// src/nearby.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

/** Meters between two points. */
const distance = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const [a, b, c, d] = [lat1, lon1, lat2, lon2].map((degrees) => (degrees * Math.PI) / 180)
  const h = Math.sin((c - a) / 2) ** 2 + Math.cos(a) * Math.cos(c) * Math.sin((d - b) / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(Math.min(1, h)))
}

export const nearby = async (lat: number, lon: number, limit = 20) => {
  // The distance to the shops of a cell is between min and max
  const cells = (await db.cells.all())
    .map(({ cell, shops, south, north, west, east }) => {
      const middle = [(south + north) / 2, (west + east) / 2] as const
      const corners = [distance(...middle, south, west), distance(...middle, north, west)]
      const radius = Math.max(...corners) + 1
      const center = distance(lat, lon, ...middle)
      return { cell, shops, min: center - radius, max: center + radius }
    })
    .sort((a, b) => a.max - b.max)
  // The nearest cells that have enough shops. A cell that starts farther away cannot have a nearer one
  let found = 0
  const last = cells.find(({ shops }) => (found += shops) >= limit)
  const near = cells.filter(({ min }) => !last || min <= last.max)
  const shops = await db.shops.byCell.many(near.map(({ cell }) => cell))
  return shops
    .map((shop) => ({ ...shop, meters: distance(lat, lon, shop.lat, shop.lon) }))
    .sort((a, b) => a.meters - b.meters)
    .slice(0, limit)
}
```

遠くにしか店舗がない地点でも、正しい結果を返します。日本の 3 万店舗で試すと、1 回に読む量は、中央値で 9 ファイル、150 KB、最大で 27 ファイル、290 KB でした。

- 緯度か経度が空欄の行があるときは、`where lat is not null` で除いてください。
- マス目を大きくすると、読むファイルの数は減り、読む行は増えます。0.2 度ごとにするには、設定の `* 10` を `* 5` に変えます。アプリは変えません。
- このコードはブラウザで動きます。Node.js で試すときは、[はじめに](../getting-started.md#5-nodejs-から検索する)の `try.ts` のように、`createClient` に `files` を渡します。
