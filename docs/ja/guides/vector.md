---
description: nearest() を使って、数値ベクトルや埋め込みベクトルが入力に近い行を検索する方法。
sidebar:
  order: 6
---

# ベクトル検索

`nearest()` は、クエリとして渡した数値ベクトルに近い行を距離順で返す検索関数です。テキストや画像の浮動小数点埋め込みベクトルを列に格納すれば意味検索を実装でき（既定の `metric: "cosine"` ではコサイン距離 `1 - コサイン類似度` を使用）、数値特徴量には `metric: "euclidean"` を指定できます。

`nearest()` は試験中の機能であり、今後のリリースで変更される可能性があります。また、HTTP Range リクエストに対応した配信先が必要です。

## 埋め込みモデルなしで試せる最小デモ

埋め込みモデルを用意せずに動作を試せるよう、ここでは MoMA コレクションのデータを使い、絵画のサイズと制作年から 3 次元の特徴ベクトルを作って類似作品を検索します。

```sh
npm install static-db-builder
curl -fL -o moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/6aa8da0a95e87ca67ed248577bf102a5c33afb40/Artworks.csv
```

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/parquet"
import { nearest } from "static-db-builder/engine/vector"
import { local } from "static-db-builder/host/local"
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"

export default {
  source: views(csv({ moma: "./moma.csv" }), {
    paintings: `
      with sized as (
        select ObjectID::integer as id, Title as title, coalesce(Artist, '') as artist,
          try_cast(regexp_extract("Date", '\\d{4}') as integer) as year,
          "Height (cm)"::double as height, "Width (cm)"::double as width
        from moma where Classification = 'Painting' and Title is not null)
      select id, title, artist, year, [ln(height), ln(width), year / 20]::float[] as features
      from sized where height > 0 and width > 0 and year is not null`,
  }),
  indexes: {
    paintings: { byId: exact("id"), similar: nearest("features", { metric: "euclidean" }) },
  },
  host: { ...local(), range: true, maxFile: 100_000_000 },
}
```

- `features` には対数スケールにした高さ・幅（`ln(height)`、`ln(width)`）と制作年を格納しています。対数を取ることで、小作品と大作品の間でも比率としてのサイズ差が均等に扱われます。
- `range: true` は、配信先が HTTP Range リクエストに対応していることを宣言します（GitHub Pages、S3、GCS、R2 など）。Cloudflare Workers では静的アセットではなく [R2 に配置](deploy.md#クラウドストレージに置く)してください。
- `maxFile: 100_000_000` は、単一のベクトルファイルが収まるよう `local()` の既定上限（25 MiB）を引き上げています。

## ベクトルインデックスへクエリを実行する

ゴッホの「星月夜」を ID で取得し、特徴ベクトルが近い上位 3 作品を検索します。結果の各要素は `{ row, distance }` の形式です。

```ts
// similar.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

const read = async (path: string) => new Uint8Array(await readFile(`public/${path}`))
const db = await createClient(search, {
  files: (path) => read(path).then((data) => data.buffer, () => null),
  range: async (path, start, length) => (await read(path)).slice(start, start + length).buffer,
})

const [painting] = await db.paintings.byId(79802) // 星月夜
// Parquet から返される型付きリストを通常の数値配列へ変換して渡す
const hits = await db.paintings.similar(painting.features.map(Number), { limit: 3 })
console.log(hits.map(({ row, distance }) => `${row.title}, ${row.artist}, ${row.year} (${distance.toFixed(3)})`))
```

インデックスをビルドして実行します。

```sh
npx sdb build
node similar.ts
```

```text
[
  'The Starry Night, Vincent van Gogh, 1889 (0.000)',
  'The Olive Trees, Vincent van Gogh, 1889 (0.014)',
  'Dinnertime, Édouard Vuillard, 1889 (0.072)'
]
```

距離 `0` の先頭要素は、クエリ元となった作品自身です。

## ブラウザでの利用と意味検索

- **ブラウザからの利用**: ホストした URL から読み込む場合は `createClient(search, { from: "https://..." })`（同一オリジンなら `from` 省略可）を使うだけで、HTTP Range リクエストが自動送信されます。自前の `files` や `range` ローダーは不要です。
- **埋め込みベクトルによる意味検索**: 元テーブルに固定長の `float[]` 埋め込みベクトルを格納し、`metric` を省略（または `metric: "cosine"` を指定）します。クエリ時はインデックス作成時と同じモデルでユーザー入力をベクトル化し、`nearest()` に渡してください。

初回クエリでは距離計算のために全ベクトルをダウンロードします。オプション、バリデーション制限、読み取りデータ量の詳細は[近いベクトルを検索する](../reference/search.md#近いベクトルを検索する)を参照してください。
