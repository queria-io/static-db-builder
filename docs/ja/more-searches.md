---
description: はじめにで作ったページに、入力の候補、SQL での検索、似た絵の検索を追加する手順。
sidebar:
  label: SQL とベクトル検索
  order: 3
---

# オートコンプリート、SQL、ベクトル検索

[はじめに](getting-started.md)で作ったページに、3 種類の検索を追加します。

- 入力の途中で、題名の候補を出す
- 部門や制作年などの条件を、SQL で書いて検索する
- 大きさと制作年が近い絵を探す

最後に、SQL の検索で読む量を減らします。

## 1. 設定に検索を追加する

はじめにを最後まで終えたプロジェクトを使います。SQL の検索には SQLite を使うので、インストールします。

```sh
npm install @journeyapps/wa-sqlite
```

`sdb.config.ts` を次の内容に置き換えます。

```ts
// sdb.config.ts
import assert from "node:assert/strict"
import { contains, exact, prefix } from "static-db-builder/engine/parquet"
import { sqlite } from "static-db-builder/engine/sqlite"
import { nearest } from "static-db-builder/engine/vector"
import { local } from "static-db-builder/host/local"
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"
import type { Database } from "./src/sdb.generated.ts"

export default {
  source: views(csv({ moma: "./moma.csv" }), {
    artworks: `
      select ObjectID::integer as id, Title as title, coalesce(Artist, '') as artist, Department as department
      from moma where Title is not null`,
    catalog: `
      select ObjectID::integer as id, Title as title,
        coalesce(Artist, '') as artist, Department as department,
        try_cast(regexp_extract("Date", '\\d{4}') as integer) as year
      from moma where Title is not null`,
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
    artworks: {
      byId: exact("id"),
      search: contains("title", { filterBy: "department" }),
    },
    catalog: {
      suggest: prefix("title"),
      sql: sqlite({ indexes: [["department", "year"], ["artist"]] }),
    },
    paintings: {
      byId: exact("id"),
      similar: nearest("features", { metric: "euclidean" }),
    },
  },
  // SQLite とベクトルはファイルの一部を読む。GitHub Pages と Vite のサーバーは対応している
  host: { ...local(), range: true, maxFile: 100_000_000 },
  check: {
    async expect(db: Database) {
      const artworks = await db.artworks.search("lamp", { where: { department: "Painting & Sculpture" } })
      assert(artworks.some((artwork) => artwork.title === "Cat Lamp"), "Cat Lamp が見つかりません")
    },
  },
}
```

追加した検索は 3 つです。

- `suggest`: 題名の先頭の文字から検索します。大文字と小文字は区別しません。
- `sql`: SQL で検索します。`indexes` には、よく使う条件の列を書きます。ここでは、部門と制作年、作者で検索できるようにしています。
- `similar`: `features` の値が近い絵を探します。ここでは、高さ、幅、制作年を使います。`ln` は対数です。10 cm と 20 cm の差と、1 m と 2 m の差を、同じ大きさとして扱うために使います。

`suggest` と `sql` は、列を増やした新しいテーブル `catalog` に付けました。題名の検索は前と同じ `artworks` を使うので、ページが読む量は増えません。

`sqlite()` と `nearest()` は試験中で、リリースのたびに変わることがあります。また、ファイルの一部だけを読めるところに置く必要があります。GitHub Pages では、上の設定の `host` のように `range: true` を付けると使えます。Cloudflare Workers では、静的アセットではなく [R2 に置いてください](guide/deploy.md#クラウドのストレージに置く)。

インデックスを作り直します。

```sh
npx sdb build
```

## 2. Node.js から検索する

まず、手元のインデックスを開くファイル `open.ts` を作ります。

```ts
// open.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { useWasm } from "static-db-builder/engine/sqlite/client"
import { search } from "./src/sdb.generated.ts"

useWasm(await readFile("node_modules/@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"))

const read = async (path: string) => new Uint8Array(await readFile(`public/${path}`))

export const db = await createClient(search, {
  files: (path) => read(path).then((data) => data.buffer, () => null),
  range: async (path, start, length) => (await read(path)).slice(start, start + length).buffer,
})
```

`files` はファイル全体を、`range` はファイルの一部を読む関数です。サイトの URL から読むときは、どちらも必要ありません。

### 入力の候補

```ts
// suggest.ts
import { db } from "./open.ts"

const artworks = await db.catalog.suggest("starry")
console.log(artworks.map((artwork) => artwork.title))
```

```sh
node suggest.ts
```

```text
[ 'Starry Night', 'Starry Night Variation Number Two' ]
```

### SQL

```ts
// sql.ts
import { db } from "./open.ts"

const rows = await db.catalog.sql(
  "select title, artist, year from catalog where department = ? and year between ? and ? order by year limit 3",
  ["Painting & Sculpture", 1889, 1895],
)
console.log(rows)
```

```sh
node sql.ts
```

```text
[
  {
    title: 'Portrait of Meijer de Haan',
    artist: 'Paul Gauguin',
    year: 1889
  },
  { title: 'Dinnertime', artist: 'Édouard Vuillard', year: 1889 },
  {
    title: 'Portrait of Joseph Roulin',
    artist: 'Vincent van Gogh',
    year: 1889
  }
]
```

### 似た絵

ゴッホの「星月夜」に近い絵を探します。

```ts
// similar.ts
import { db } from "./open.ts"

const [painting] = await db.paintings.byId(79802) // 星月夜
const hits = await db.paintings.similar(painting.features.map(Number), { limit: 4 })
console.log(hits.map(({ row }) => `${row.title}, ${row.artist}, ${row.year}`))
```

```sh
node similar.ts
```

```text
[
  'The Starry Night, Vincent van Gogh, 1889',
  'The Olive Trees, Vincent van Gogh, 1889',
  'Dinnertime, Édouard Vuillard, 1889',
  'Opus 217. Against the Enamel of a Background Rhythmic with Beats and Angles, Tones, and Tints, Portrait of M. Félix Fénéon in 1890, Paul Signac, 1890'
]
```

意味が近いものを探したいときは、文章や画像から作った埋め込みベクトルを列に入れて、同じように検索します。

## 3. ページに入力の候補を追加する

`src/search.ts` を次の内容に置き換えます。`suggest` が増えています。

```ts
// src/search.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, { limit: 20, ...(department && { where: { department } }) })

export const suggest = async (text: string) =>
  text.length < 2 ? [] : db.catalog.suggest(text)
```

`index.html` の検索欄を、次のように変えます。

```html
<input name="text" type="search" list="titles" placeholder="lamp" aria-label="題名" />
<datalist id="titles"></datalist>
```

`src/main.ts` は、最初の行を次の 1 行目に変え、残りを末尾に追加します。

```ts
// src/main.ts
import { find, suggest } from "./search.ts"

const titles = document.getElementById("titles")

form.addEventListener("input", async () => {
  const artworks = await suggest(read().text)
  const options = [...new Set(artworks.map(({ title }) => title))].slice(0, 8).map((title) => new Option(title))
  titles?.replaceChildren(...options)
})
```

`npm run dev` を実行し、検索欄に `starry` と入力してください。その文字で始まる題名が、候補として表示されます。

## 4. SQL の検索で読む量を減らす

作者の名前から、部門ごとの作品の数を調べるとします。今のインデックスには作者の列しかないので、SQLite は、部門を知るために作品の行を 1 つずつ読みます。作品の多い作者では、読む量が増えます。

インデックスに部門の列も入れると、読む量が減るはずです。`sdb benchmark` で、今の設定と比較します。

```ts
// benchmarks/artist.bench.ts
import { readFile } from "node:fs/promises"
import { defineBenchmark } from "static-db-builder/config"
import { sqlite } from "static-db-builder/engine/sqlite"
import { useWasm } from "static-db-builder/engine/sqlite/client"
import type { Database, Rows } from "../src/sdb.generated.ts"

useWasm(await readFile("node_modules/@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"))

const count = "select department, count(*) as n from catalog where artist = ? group by department"

export default defineBenchmark<Rows>({
  search: async (db: Database, artist: string) =>
    (await db.catalog.sql(count, [artist])).map((row) => `${row.department}: ${row.n}`),
  cases: [
    { query: "Pablo Picasso", expected: ["Painting & Sculpture: 72"] },
    { query: "Isamu Noguchi" },
  ],
  candidates: {
    "with-department": {
      catalog: { sql: sqlite({ indexes: [["department", "year"], ["artist", "department"]] }) },
    },
  },
  pick: { require: { regressions: 0 }, minimize: "bytes" },
})
```

```sh
npx sdb benchmark artist
```

```text
                   Correct  ...  First search  ...  Reads
current                1/1             1.9 MiB        110
with-department *      1/1           170.2 KiB        6.5

* with-department has the lowest bytes where failed <= current and regressions <= 0. To use it, edit sdb.config.ts:

indexes.catalog.sql
- sqlite({ indexes: [["department", "year"], ["artist"]] })
+ sqlite({ indexes: [["department", "year"], ["artist", "department"]] })
```

列の一部は省いています。最初の検索で読む量は 1.9 MB から 170 KB に、読む回数は 110 回から 6.5 回に減りました。

`sdb.config.ts` を `+` の行に書き換え、`npx sdb build` を実行します。`sql.ts` やページのコードは、変える必要がありません。

## 次にすること

- [エンジンの比較](guide/engines.md): ほかの検索の種類を見る
- [ベンチマーク](guide/benchmark.md): 自分のデータで設定を比較する
- [設定の最適化](guide/optimize.md): 速い設定や安い設定を SDB に探させる
- [アプリへの組み込み](guide/apps.md): React で使う、検索の API を作る
