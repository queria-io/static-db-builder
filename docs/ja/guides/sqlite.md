---
description: 大きいテーブルを、データの一部だけを読んで SQL の条件で検索する方法。
sidebar:
  order: 6
---

# SQLite での SQL 検索

`sqlite()` を使うと、大きいテーブルでも、条件を自由に組み合わせて検索できます。検索のたびに読むのは、データの一部だけです。小さいテーブルには、準備の少ない [`query()` や `sql()`](tables.md#自由な条件で検索する) を使ってください。

`sqlite()` は試験中で、リリースのたびに変わることがあります。

## SQL で検索する

16 万件の美術作品を、部門と制作年で検索する例です。SQLite をインストールし、データをダウンロードします。

```sh
npm install static-db-builder @journeyapps/wa-sqlite
curl -L -o moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/6aa8da0a95e87ca67ed248577bf102a5c33afb40/Artworks.csv
```

```ts
// sdb.config.ts
import { sqlite } from "static-db-builder/engine/sqlite"
import { local } from "static-db-builder/host/local"
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"

export default {
  source: views(csv({ moma: "./moma.csv" }), {
    artworks: `
      select ObjectID::integer as id, Title as title,
        coalesce(Artist, '') as artist, Department as department,
        try_cast(regexp_extract("Date", '\\d{4}') as integer) as year
      from moma where Title is not null`,
  }),
  indexes: {
    artworks: { sql: sqlite({ indexes: [["department", "year"], ["artist"]] }) },
  },
  host: { ...local(), range: true, maxFile: 100_000_000 },
}
```

- `indexes` には、よく使う条件の列を書きます。ここでは、部門と制作年、作者で検索できるようにしています。
- `range: true` は、公開する場所がファイルの一部だけを返せることを表します。GitHub Pages は返せます。Cloudflare Workers では、静的アセットではなく [R2 に置いてください](deploy.md#クラウドのストレージに置く)。

利用者が入力した値は、`?` に渡します。

```ts
// sql.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { useWasm } from "static-db-builder/engine/sqlite/client"
import { search } from "./src/sdb.generated.ts"

useWasm(await readFile("node_modules/@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"))

const read = async (path: string) => new Uint8Array(await readFile(`public/${path}`))
const db = await createClient(search, {
  files: (path) => read(path).then((data) => data.buffer, () => null),
  range: async (path, start, length) => (await read(path)).slice(start, start + length).buffer,
})

const rows = await db.artworks.sql(
  "select title, artist, year from artworks where department = ? and year between ? and ? order by year limit 3",
  ["Painting & Sculpture", 1889, 1895],
)
console.log(rows)
```

`files` はファイル全体を、`range` はファイルの一部を読む関数です。サイトの URL から読むときは、どちらも必要ありません。

```sh
npx sdb build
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

## 読む量を減らす

作者の名前から、部門ごとの作品の数を調べるとします。今のインデックスには作者の列しかないので、SQLite は、部門を知るために作品の行を 1 つずつ読みます。作品の多い作者では、読む量が増えます。

インデックスに部門の列も入れると、読む量が減るはずです。[`sdb benchmark`](benchmark.md) で、今の設定と比較します。

```ts
// benchmarks/artist.bench.ts
import { readFile } from "node:fs/promises"
import { defineBenchmark } from "static-db-builder/config"
import { sqlite } from "static-db-builder/engine/sqlite"
import { useWasm } from "static-db-builder/engine/sqlite/client"
import type { Database, Rows } from "../src/sdb.generated.ts"

useWasm(await readFile("node_modules/@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm"))

const count = "select department, count(*) as n from artworks where artist = ? group by department"

export default defineBenchmark<Rows>({
  search: async (db: Database, artist: string) =>
    (await db.artworks.sql(count, [artist])).map((row) => `${row.department}: ${row.n}`),
  cases: [
    { query: "Pablo Picasso", expected: ["Painting & Sculpture: 72"] },
    { query: "Isamu Noguchi" },
  ],
  candidates: {
    "with-department": {
      artworks: { sql: sqlite({ indexes: [["department", "year"], ["artist", "department"]] }) },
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
current                1/1             1.6 MiB         96
with-department *      1/1           120.0 KiB        5.5

* with-department has the lowest bytes where failed <= current and regressions <= 0. To use it, edit sdb.config.ts:

indexes.artworks.sql
- sqlite({ indexes: [["department", "year"], ["artist"]] })
+ sqlite({ indexes: [["department", "year"], ["artist", "department"]] })
```

列の一部は省いています。最初の検索で読む量は 1.6 MB から 120 KB に、読む回数は 96 回から 5.5 回に減りました。

`sdb.config.ts` を `+` の行に書き換え、`npx sdb build` を実行します。`sql.ts` は、変える必要がありません。

Cloudflare Workers での準備、制限、処理速度は、[SQL でテーブルを検索する](../reference/search.md#sql-でテーブルを検索する)にあります。
