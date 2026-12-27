---
description: 地点を含む区域や、地点に近い場所を検索する方法。
sidebar:
  order: 4
---

# 位置で検索する

地点を[含む区域](#地点を含む区域を検索する)と、地点に[近い場所](#近い順に検索する)の検索方法を説明します。

## 地点を含む区域を検索する

`covers()` は、緯度と経度を渡すと、その点を含む区域の行を返します。市区町村の境界から、ある地点の市区町村を調べるときなどに使います。

```ts
import { covers } from "static-db-builder/engine/parquet"

indexes: { areas: { at: covers("geometry") } }
```

```ts
const rows = await db.areas.at({ latitude: 35.6812, longitude: 139.7671 })
```

- 列には、GeoJSON の `Polygon` か `MultiPolygon` を文字列で入れます。座標は WGS 84 の経度、緯度の順です。DuckDB の `spatial` 拡張では `ST_AsGeoJSON(geometry)::VARCHAR` で作れます。
- 返す行には、形の列が入りません。含む区域がなければ空の配列を返し、区域が重なる場所では複数の行を返します。隣り合う区域が共有する境界線の上の点は、どちらか一方の区域だけに含めます。形の列が NULL の行と、座標のない空の区域はインデックスに入りません。
- 区域は地図のタイルと同じ格子で切り分け、1 回の検索で 1 ファイルを読みます。格子の細かさは `covers("geometry", { level: 14 })` のように 1 から 15 で指定します。既定は 15 で、東京付近では約 1 km 四方です。小さくすると区域を切り分ける数が減り、1 つの格子に入る境界が増えます。
- 座標は約 1 cm の単位に丸めて保存します。経度 180 度をまたぐ区域は、180 度で分けた `MultiPolygon` にします。緯度が約 ±85.05 度より外の点には対応せず、空の配列を返します。

## 近い順に検索する

現在地の近くの店舗を表示するには、店舗を 0.1 度ごとのセルに分け、地点の周りのセルを検索します。SDB にはこのための検索関数がないので、読むセルはアプリで選びます。この設定では、セルの名前を付けた店舗のテーブルと、セルの小さなテーブルを作ります。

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

アプリは、セルのテーブルを 1 回読み、近い 20 件が入っている可能性のあるセルを計算して、そのセルだけを読みます。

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

- このコードはブラウザで動きます。Node.js で試すときは、[はじめに](../getting-started.md#5-nodejs-から検索する)の `try.ts` のように、`createClient` に `files` を渡します。
- どの店舗からも遠い地点でも、正確な結果を返します。日本の 3 万店舗では、1 回の呼び出しで読むのは中央値で 9 ファイル、150 KB、最大で 27 ファイル、290 KB でした。
- 緯度か経度が空の行は、どのセルにも入りません。`where lat is not null` で除いてください。
- セルを大きくすると、1 回に読むファイルは減り、行は増えます。0.2 度ごとにするには、設定の `* 10` を `* 5` に変えます。アプリは変わりません。
- 全部の行を合わせても数百 KB なら、[`all()`](../reference/search.md) ですべて読んで並べ替える方が簡単です。
