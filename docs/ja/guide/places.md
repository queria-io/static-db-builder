---
description: covers() で、緯度と経度を含む区域を検索する。
sidebar:
  order: 4
---

# 位置で検索する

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
