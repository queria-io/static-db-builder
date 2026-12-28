---
description: 数値や埋め込みベクトルが、入力に近い行を検索する方法。
sidebar:
  order: 5
---

# ベクトル検索

`nearest()` は、ベクトル（数値の並び）が入力に近い行を検索します。文章や画像から作った埋め込みベクトルを列に入れると、意味が近いものを検索できます。

`nearest()` は試験中で、リリースのたびに変わることがあります。

大きさと制作年が近い絵を検索する例です。データをダウンロードします。

```sh
npm install static-db-builder
curl -L -o moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/6aa8da0a95e87ca67ed248577bf102a5c33afb40/Artworks.csv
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

- `features` がベクトルです。高さ、幅、制作年を入れています。`ln` は対数です。10 cm と 20 cm の差と、1 m と 2 m の差を、同じ大きさとして扱うために使います。
- `range: true` は、公開する場所がファイルの一部だけを返せることを表します。GitHub Pages は返せます。Cloudflare Workers では、静的アセットではなく [R2 に置いてください](deploy.md#クラウドのストレージに置く)。

ゴッホの「星月夜」に近い絵を検索します。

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
const hits = await db.paintings.similar(painting.features.map(Number), { limit: 3 })
console.log(hits.map(({ row }) => `${row.title}, ${row.artist}, ${row.year}`))
```

`files` はファイル全体を、`range` はファイルの一部を読む関数です。サイトの URL から読むときは、どちらも必要ありません。

```sh
npx sdb build
node similar.ts
```

```text
[
  'The Starry Night, Vincent van Gogh, 1889',
  'The Olive Trees, Vincent van Gogh, 1889',
  'Dinnertime, Édouard Vuillard, 1889'
]
```

最初の結果は、入力した絵そのものです。

意味で検索するときは、列のベクトルを作ったのと同じモデルを使って、アプリで入力のベクトルを作ります。

設定、制限、読む量は、[近いベクトルを検索する](../reference/search.md#近いベクトルを検索する)にあります。
