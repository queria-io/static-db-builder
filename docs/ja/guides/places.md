---
description: 緯度・経度から地点を含む区域を検索したり、現在地に近い場所を近い順に取得する方法。
sidebar:
  order: 4
---

# 地理空間検索

緯度・経度を使った 2 つの地理空間クエリを説明します。

- [地点を含む区域を検索する](#地点を含む区域を検索する): 指定した座標がどの市区町村・エリアに含まれるかを調べる
- [近い順に検索する](#近い順に検索する): 現在地から近い店舗や施設を距離順に取得する

## 地点を含む区域を検索する

ジオメトリ列に対して `covers()` の検索インデックスを定義します。緯度・経度を渡してクエリを実行すると、その地点を含む区域の行を返します。

```ts
import { covers } from "static-db-builder/engine/parquet"

indexes: { areas: { at: covers("geometry") } }
```

```ts
const rows = await db.areas.at({ latitude: 35.6812, longitude: 139.7671 })
```

どの区域にも含まれない地点では空配列を返し、区域が重なっている場所では一致するすべての行を返します。なお、ジオメトリ列自体はクエリ結果に含まれません。

ジオメトリ列には GeoJSON の `Polygon` または `MultiPolygon` を文字列で格納してください。座標系は世界測地系（WGS 84）で、`[経度, 緯度]` の順です。DuckDB の `spatial` 拡張を使えば `ST_AsGeoJSON(geometry)::VARCHAR` で生成できます。

### 仕様と注意点

- 隣接する区域の境界線上にある地点は、どちらか一方の区域のみに属します。
- ジオメトリ列が `null` の行や、座標を持たない区域は検索対象になりません。
- 経度 180 度をまたぐ区域は、経度 180 度で分割した `MultiPolygon` に変換してください。
- グリッド分割に Web メルカトル投影を使っているため、緯度が約 ±85.05 度を超える地点は非対応となり空配列を返します。
- ポリゴンはグリッドセルに分割してインデックス化されます。解像度は `covers("geometry", { level: 14 })` のように `level`（1〜15、既定値 15）で調整できます。値を小さくするとセルが大きくなり、広域な区域を扱う際のインデックスサイズを抑えられます。逆に値を大きくすると狭い区域での候補セルをより細かく絞り込めます。

## 近い順に検索する

SDB には距離順の検索関数は用意されていませんが、グリッドセルを組み合わせることで正確な近傍検索を実装できます。

1. 地図を 0.1 度ごとのグリッドセルに分割し、各店舗にセルのキーを付与する。
2. クエリ時に、上位 `limit` 件を含み得る近隣セルの店舗だけを読み込み、正確な距離を計算して並べ替える。

店舗数が少なく全行でも数百 KB 程度に収まる場合は、[`all()`](../reference/search.md) で全件読み込んでアプリ側で並べ替えるほうがシンプルです。

`sdb.config.ts` では `views()` を使い、セル単位で引く `shops` テーブルと、各セルの範囲・店舗数をまとめた小さな `cells` テーブルを作成します。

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

クエリ時にはまず `cells` を読み込み、各セルの中心と外接半径から「そのセル内の店舗までの距離の上限（`max`）と下限（`min`）」を求めます。`max` の昇順で店舗数を累計して `limit` 件に達したセルを基準にすると、`min` がその基準の `max` を超えるセルにはより近い店舗が存在しないため枝刈りできます。残った候補セルは `db.shops.byCell.many(...)` でまとめて 1 回の呼び出しで取得します。

```ts
// src/nearby.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

/** 2 点間の距離（メートル）を Haversine 式で計算する */
const distance = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const [a, b, c, d] = [lat1, lon1, lat2, lon2].map((degrees) => (degrees * Math.PI) / 180)
  const h = Math.sin((c - a) / 2) ** 2 + Math.cos(a) * Math.cos(c) * Math.sin((d - b) / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(Math.min(1, h)))
}

export const nearby = async (lat: number, lon: number, limit = 20) => {
  // 各セル内の店舗までの距離は min 以上 max 以下に収まる
  const cells = (await db.cells.all())
    .map(({ cell, shops, south, north, west, east }) => {
      const middle = [(south + north) / 2, (west + east) / 2] as const
      const corners = [distance(...middle, south, west), distance(...middle, north, west)]
      const radius = Math.max(...corners) + 1
      const center = distance(lat, lon, ...middle)
      return { cell, shops, min: center - radius, max: center + radius }
    })
    .sort((a, b) => a.max - b.max)
  // 累計件数が limit に達するセルを特定し、それより確実に遠いセルを除外する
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

この枝刈りロジックにより、近くに店舗がない地点でも正確に上位 `limit` 件を取得できます。

- 緯度や経度が `null` の行が含まれる場合は、ビューの SQL に `where lat is not null and lon is not null` を加えて除外してください。
- セルを大きくすると読み取り回数は減りますが、1 セルあたりの読み取りデータ量は増えます。0.2 度刻みに変更する場合は `sdb.config.ts` の `* 10` を `* 5` に変えるだけでよく、アプリ側のコード変更は不要です。
- このコードはブラウザでそのまま動作します。Node.js で試す場合は、[Node.js の検索 API](apps.md#nodejs-の検索-api) の `try.ts` と同様に `createClient()` へ `files` を渡してください。
