---
description: HTTP Range リクエストで必要なページだけを読み込み、大規模テーブルに SQL クエリを実行する方法。
sidebar:
  order: 7
---

# SQLite での SQL 検索

`sqlite()` を使うと、テーブル全体をダウンロードできない大規模データに対しても自由な条件の SQL クエリを実行できます。SDB がテーブルを単一の SQLite データベースファイルに変換し、クライアントは HTTP Range リクエストでクエリに必要なページだけを読み込みます。小規模テーブルには、セットアップが簡単な [`query()` または `sql()`](tables.md#自由な条件で検索する) を使ってください。

`sqlite()` は試験中の機能であり、今後のリリースで変更される可能性があります。また、HTTP Range リクエストに対応した配信先が必要です。

## SQL で検索する

MoMA コレクションの 16 万件の美術作品を、部門・作者・制作年で検索する例です。`@journeyapps/wa-sqlite` をインストールし、CSV をダウンロードします。

```sh
npm install static-db-builder @journeyapps/wa-sqlite
curl -fL -o moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/6aa8da0a95e87ca67ed248577bf102a5c33afb40/Artworks.csv
```

`sdb.config.ts` で `sqlite()` を定義し、`WHERE` や `ORDER BY` で頻繁に使う列に SQLite のインデックスを指定します。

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

- `indexes` は SQLite ファイル内に B-tree インデックスを作成します。最もよく使う検索条件のインデックスを先頭に書くと、SDB がその順序で行を格納するため関連ページが近接し、読み取りデータ量をさらに減らせます。
- `range: true` は、`local()` の配信先（GitHub Pages など）が HTTP Range リクエストに対応していることを示します。Cloudflare Workers で運用する場合は静的アセットではなく [R2 に配置](deploy.md#クラウドストレージに置く)してください。
- `maxFile: 100_000_000` は、SQLite ファイル 1 つが収まるように `local()` の既定ファイルサイズ上限（25 MiB）を引き上げています。

ユーザー入力の値は SQL に直接埋め込まず、必ず `?` プレースホルダの引数として渡してください。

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

データベースをビルドしてクエリを実行します。

```sh
npx sdb build
node sql.ts
```

```text
[
  { title: 'Portrait of Meijer de Haan', artist: 'Paul Gauguin', year: 1889 },
  { title: 'Dinnertime', artist: 'Édouard Vuillard', year: 1889 },
  { title: 'Portrait of Joseph Roulin', artist: 'Vincent van Gogh', year: 1889 }
]
```

### ブラウザでの利用

ブラウザから公開 URL 上のファイルを読み込む場合は、`files` や `range` ローダーを自前で渡す必要はありません。`createClient(search, { from: "https://..." })`（同一オリジンなら `from` 省略可）を使うだけで HTTP Range リクエストが自動送信されます。

また、通常ブラウザでは `useWasm()` の呼び出しも不要です。バンドラの構成上 `wa-sqlite-async.wasm` が自動解決されない場合のみ、初回クエリ前に `.wasm` ファイルを取得してバイト列を渡してください。

```ts
import { useWasm } from "static-db-builder/engine/sqlite/client"

useWasm(await (await fetch("/wa-sqlite-async.wasm")).arrayBuffer())
```

## カバリングインデックスで読み取りデータ量を減らす

`sqlite()` はネットワーク越しにページ単位で読み込みを行い、既定の読み込み上限（`maxReadBytes`: 4 MiB）を超えるとエラーで停止します。そのため、SQLite インデックスの設計が通信量とレスポンス速度に直結します。

たとえば、特定の作者について部門ごとの作品数を集計するクエリを考えます。

```sql
select department, count(*) as n
from artworks
where artist = ?
group by department
```

`indexes: [["department", "year"], ["artist"]]` のままでは、`artist` インデックスで該当行を見つけたあと、`department` を取得するためにテーブル本体の行を 1 件ずつ参照する必要があります。作品数の多い作者ほど複数ページにまたがる読み込みが発生します。

ここでインデックスに `department` を加えると**カバリングインデックス**になり、テーブル本体を読まずにインデックスの B-tree だけでクエリを完結できます。

```diff
  indexes: {
-   artworks: { sql: sqlite({ indexes: [["department", "year"], ["artist"]] }) },
+   artworks: { sql: sqlite({ indexes: [["department", "year"], ["artist", "department"]] }) },
  },
```

2 名の作者（Pablo Picasso、Isamu Noguchi）に対するクエリを [`sdb benchmark`](benchmark.md) で計測した平均値の比較は次のとおりです。

| インデックス設定 | 初回クエリの読み取りデータ量（平均） | 読み取り回数（平均） |
|---|---|---|
| `["artist"]` | 1.6 MiB | 96 |
| `["artist", "department"]`（カバリング） | 120.0 KiB | 5.5 |

`sdb.config.ts` の `indexes` を変更して `npx sdb build` を実行し直すだけで反映され、アプリ側のクエリコードは変更不要です。

独自のクエリでインデックス候補を比較する方法は[ベンチマーク](benchmark.md)を、Cloudflare Workers での設定や型の制約、`maxReadBytes` オプションについては[SQL でテーブルを検索する](../reference/search.md#sql-でテーブルを検索する)を参照してください。
