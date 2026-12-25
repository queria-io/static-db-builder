---
description: 1 つの索引に、補完、SQL、似たものの検索を加え、アプリを変えずにデータの保存のしかたを変える手順。
sidebar:
  order: 3
---

# 検索の種類を増やす

[はじめに](getting-started.md)で作ったページは、題名で検索します。このチュートリアルでは、同じデータに、入力の補完、SQL、似た絵の検索の 3 種類を加えます。必要なファイルの形式はそれぞれ違いますが、どれも `sdb.config.ts` に書き足し、同じ `db` から呼び出します。そのあと、アプリを変えずに、ファイルの保存のしかたを変えます。

## 1. 設定に検索を加える

SQL は SQLite で実行するので、アプリに SQLite を入れます。はじめのチュートリアルで完成したプロジェクトから始めます。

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
      select ObjectID::integer as id, Title as title, lower(Title) as title_key,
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
      search: contains("title", { filterBy: "department", normalize: ["nfkc", "lowercase"] }),
    },
    catalog: {
      suggest: prefix("title_key"),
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

- 新しい検索は、列を増やした 2 つ目の表 `catalog` に付けます。題名の検索は `artworks` のままなので、ページが読むファイルは大きくなりません。
- `suggest` は、題名を先頭の文字から探します。`prefix` は大文字と小文字を区別するので、SQL で小文字の列 `title_key` を加えます。
- `sql` では、条件をアプリ側で書けます。2 つのインデックスは、部門と年で探すときと、作者で探すときのためのものです。
- `similar` は、`features` の値が近い絵を探します。ここでは高さ、幅、制作年を使います。`ln` を付けると、10 cm と 20 cm の差を、1 m と 2 m の差と同じ大きさで比べます。意味の近さで探すときは、文章や画像の埋め込みベクトルを列にします。

`sqlite()` と `nearest()` は試験中で、どのリリースでも変わることがあります。ファイルの一部を返せる置き場所が必要です。Cloudflare Workers の静的アセットは対応していないので、[R2 に置きます](guide/deploy.md#クラウドのストレージに置く)。

列が増えて生成される型が変わるので、`--update` を付けて受け入れます。

```sh
npx sdb build --update
```

## 2. アプリから呼び出す

手元のディスクの索引を開く `open.ts` を作ります。`range` はファイルの一部を返す関数です。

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

### 補完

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

検索ごとに、Parquet、SQLite、ベクトルのファイルを使い分けています。コードからは、どれも同じ設定から型が付いた、1 つの `db` の関数です。ファイルは SDB がまとめて作って切り替えるので、どの検索も同じバージョンのデータを読みます。`httpFiles` と `httpRange` を渡して `db` を作れば、ページの中でも同じように呼び出せます。

## 3. ページに補完を加える

`src/search.ts` を次の内容に置き換えます。`suggest` を加え、ファイルの一部を読む検索が設定に入ったので `range` を渡します。

```ts
// src/search.ts
import { createClient, httpFiles, httpRange } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { files: httpFiles("/"), range: httpRange("/") })

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, department ? { where: { department } } : {})

export const suggest = async (text: string) =>
  text.length < 2 ? [] : db.catalog.suggest(text.toLowerCase())
```

`index.html` の検索欄に、候補の一覧を付けます。

```html
<input name="text" type="search" list="titles" placeholder="lamp" aria-label="題名" />
<datalist id="titles"></datalist>
```

`src/main.ts` の最初の行を、`suggest` も読み込むように変え、残りを末尾に加えます。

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

`npm run dev` を実行して `starry` と入力すると、その文字で始まる題名がブラウザに候補として出ます。

## 4. アプリを変えずに保存のしかたを変える

作者ごとに、各部門の作品数を調べる使い方が増えたとします。`artist` のインデックスで行は見つかりますが、SQLite は部門を知るために 1 行ずつ読みます。作品の多い作者では、読む量が増えます。部門も入れたインデックスにすると、読む量は減るでしょうか。ベンチマークで測ります。書くのは、変える所だけです。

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
current                0/1           546.2 KiB         27
with-department *      1/1           154.2 KiB        5.5

current: 1 cases failed, such as: The query read more than 4194304 bytes of catalog. Add an index for its conditions, or raise maxReadBytes

* with-department has the lowest bytes where failed <= current and regressions <= 0. To use it, edit sdb.config.ts:

indexes.catalog.sql
- sqlite({ indexes: [["department", "year"], ["artist"]] })
+ sqlite({ indexes: [["department", "year"], ["artist", "department"]] })
```

列の一部は省いています。今の設定では、データに 1,408 点の作品がある Pablo Picasso の検索が、1 回の検索で読む量の上限（4 MiB）を超えて止まります。部門をインデックスに入れると期待した答えが返り、最初の検索で読む量は 154 KB です。

`+` の行を `sdb.config.ts` に写し、`npx sdb build` を実行します。SDB が新しいファイルを作ります。`sql.ts`、`open.ts`、ページは変えずに済み、新しいファイルにも `check` がもう一度実行されます。

## SDB が引き受けること

| 変わること | 自分がすること | SDB がすること |
|---|---|---|
| データが 6 件から 16 万件に増える | `sdb build` を実行する | 題名の検索のファイルを分け直す（数個から約 2,000 個に） |
| 別の種類の検索が必要になる | `indexes` に 1 行加える | その検索に合う形式のファイルを作り、型の付いた関数を `db` に加える |
| 検索のされ方が変わる | `sdb benchmark` で設定を比べる。または `sdb optimize` に提案させる | 設定ごとにビルドし、ファイル数、読む量、往復の回数を測り、変える行を示す |
| 別のストレージに移る | `host` と、アプリの URL を変える | 新しい置き場所の上限に合わせてファイルを作り、アップロードし、バージョンを切り替える |

どの場合も、ファイルの名前や分け方を決めたり、ファイルを探すコードを書いたりする必要はありません。

## 次にすること

- 検索の種類をすべて見て選ぶ: [エンジンを選ぶ](guide/engines.md)
- 自分の質問で設定を比べる: [検索の設定を比べて選ぶ](guide/benchmark.md)
- 設定を SDB に探させる: [使い方に合う設定を探す](guide/optimize.md)
- React や API で使う: [アプリから検索する](guide/apps.md)
