---
description: 列をコードで宣言する低水準の API と、ファイルの分け方・manifest・読み方の仕組み。
sidebar:
  order: 9
---

# 内部構造と低レベル API

SDB を普通に使うときは、このページを読む必要はありません。`sdb.config.ts` に検索を書く方法（[はじめに](../getting-started.md)）でできないことをするときや、SDB の仕組みを知りたいときに読んでください。

- [コードで列を宣言する](#コードで列を宣言する): `sdb.generated.ts` を使わずに、ビルドとアプリで同じ宣言を使う
- [低水準のテーブルの宣言](#低水準のテーブルの宣言): 検索の条件を関数で書く
- [ファイルの分け方](#ファイルの分け方): SDB がファイルを分ける規則と、アプリが読む順番

## コードで列を宣言する

普通は、`sdb build` が列の型を調べて `sdb.generated.ts` を作ります。列の型を自分で書くと、このファイルを使わずに、ビルドとアプリで同じ宣言を使えます。

列と検索を `search-spec.ts` に書きます。

```ts
import { integer, table, text } from "static-db-builder"
import { allRows, parquet, exact, prefix } from "static-db-builder/engine/parquet/client"
import { workersAssets } from "static-db-builder/host/workers-assets"

const articles = table({ id: integer(), title: text() })
export const spec = {
  indexes: {
    catalog: parquet(articles, {
      byId: exact(articles.id),
      suggest: prefix(articles.title),
      all: allRows(articles, { order: ["id"] }),
    }),
  },
  destination: {
    host: workersAssets(), pin: { bundled: true },
    path: "data", manifest: "manifest.json",
  },
} as const
```

```ts
// sdb.config.ts
import { parquet } from "static-db-builder/source/parquet"
import { spec } from "./search-spec.ts"

export default {
  ...spec,
  source: parquet("./articles.parquet"),
  outDir: "./dist",
}
```

`sdb build` を実行すると、`dist/data` にインデックスができます。これをサイトに置き、アプリで次のように呼びます。

```ts
import { createClient } from "static-db-builder/client"
import { spec } from "./search-spec.ts"

const db = await createClient(spec, {
  async files(path) {
    const res = await fetch("/" + path)
    if (res.status === 404) return null
    if (!res.ok) throw Error(String(res.status))
    return res.arrayBuffer()
  },
})
const hits = await db.catalog.suggest("地図") // { id: number, title: string }[]
const rows = await db.catalog.byId(42)       // 文字列を渡すと型エラー
const list = await db.catalog.all()
```

### 列の型

| 関数 | アプリで受け取る値 | 補足 |
|---|---|---|
| `text()` | `string` | |
| `integer()`、`real()` | `number` | |
| `bigint()` | `bigint` | 符号付き 64 ビット |
| `boolean()` | `boolean` | |
| `date()` | `Date` | UTC の 0 時 |
| `timestamp()` | `Date` | ミリ秒まで。それより細かい値があると、ビルドが止まる |
| `bytes()` | `Uint8Array` | BLOB の列。検索、絞り込み、並べ替えには使えない |
| `struct({ name: text(), size: integer() })` | オブジェクト | STRUCT の列。中の項目は `null` になることがある。検索、絞り込み、並べ替えには使えない |
| `list(text())` | 配列 | `struct()` と組み合わせられる |
| `nullable(text())` | `string` か `null` | 空欄のある列 |

- 元データの列は、すべて宣言します。宣言と違う列や型、`nullable()` を付けていない列の空欄があると、ビルドが止まります。
- `exact()` と `prefix()` で検索する列に空欄があるときは、元データから除いてください。
- `sdb optimize` が提案する `layout` は、ビルドの設定に `tables: { byId: { layout: { buckets: 16 } } }` のように書きます。

地域の条件や配列を使う例は、[3 つのサービスの例](https://github.com/udus122/static-db-builder/tree/main/examples)にあります。

## 低水準のテーブルの宣言

検索の条件を関数で書くときに使います。次の例は、名前が一致する行のうち、渡した分類に入る行だけを返します。

ここで使う `static-db-builder/engine/parquet/internals` は、Parquet のエンジンの中の部品です。リリースのたびに変わることがあります。

```ts
import { exact } from "static-db-builder/engine/parquet/client"
import { type Destination } from "static-db-builder/engine/parquet/internals"
import { workersAssets } from "static-db-builder/host/workers-assets"

type Item = { id: string, label: string, category: string }
type Query = { value: string, categories: Set<string> }
export const indexes = {
  byLabel: exact<Query, Item>("label", {
    key: (q) => q.value,
    order: ["id"],
    accept: (q, row) => q.categories.has(row.category),
  }),
}
export const auxiliary = { categories: { kind: "plain", order: ["category"] } } as const
export const destination: Destination = {
  host: workersAssets(), path: "data", manifest: "meta.json", pin: {bundled: true},
}
```

検索の名前（例では `byLabel`）は、すべてのテーブルを通して重ならないようにします。

### 前方一致の例

```ts
import { prefix } from "static-db-builder/engine/parquet/client";
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals";
import manifest from "./out/data/v.json" with { type: "json" };

const indexes = { suggest: prefix("labels", "label", { order: ["id"] }) };
// files(path) は同じバージョンからファイルを ArrayBuffer で取得する
const db = await createClient({ indexes, destination }, { files, manifest });
const rows = await db.suggest("東");
```

### 開く

アプリでは、`createClient` ではなく `createTableClient` で開きます。ビルドと同じ `indexes`、`auxiliary`、`destination` を渡します。

```ts
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals"
import { indexes, auxiliary, destination } from "./search-spec.ts"

const db = await createClient({ indexes, auxiliary, destination }, { files })
const rows = await db.byLabel({ value: "sample", categories: new Set(["guide"]) })
const categories = await db.categories.all<{ category: string }>()
```

- `files` と `range` は、[`createClient` に渡すもの](client.md#渡すもの)と同じです。
- Cloudflare Workers では、リクエストごとに作ります。manifest を読む回数を減らすには、`loadManifest({ destination }, { files })` の結果を `manifest` として渡します。
- `Item` のような行の型は、自分で書いたものです。データと合っているかは、SDB では確認しません。

### プランナーを差し替える

プランナーは、行をどのファイルに入れ、検索のときにどのファイルを読むかを決める部品です。変えるときは、同じ `planner` をビルドとアプリの両方に渡します。次の例は、ファイルを分ける数を 16 にします。

```ts
import { readPlanner, type Planner } from "static-db-builder/engine/parquet/internals"

export const planner: Planner = {
  plan(indexes, auxiliary) {
    const tables = readPlanner.plan(indexes, auxiliary)
    const labels = tables.byLabel
    if (labels.kind === "hash") labels.buckets = 16
    return tables
  },
}
```

| 項目 | 内容 | 渡す場所 |
|---|---|---|
| `plan` | ファイルの分け方を決める | ビルドとアプリ |
| `open` | 検索のときに読むファイルを決める | ビルドとアプリ |
| `verify` | 分け方が manifest と合うかを確認する | ビルドとアプリ |
| `write` | ファイルを書く。既定は `defaultPlanner.write` | ビルドだけ |

変えられるのは、Parquet のファイルの分け方です。ファイルの形式と manifest の形式は変えられません。

## ビルドする

検索の宣言は、アプリでも使うので別のファイルに書き、`sdb.config.ts` から import します。

```ts
// sdb.config.ts
import { fdl } from "static-db-builder/source/fdl"
import { indexes, destination, auxiliary } from "./search-spec.ts"

export default {
  source: fdl("https://example.org/items/"),
  table: "items",
  indexes,
  destination,
  outDir: "out",
  auxiliary,
}
```

### sdb build と build()

`sdb.config.ts` があるフォルダで実行します。拡張子を省いた import など、Node.js がそのまま読めない TypeScript を使うときは、`tsx` をインストールしてください。SDB が自動で使います。

```sh
npx sdb build
```

失敗したときは、前のインデックスが残ります。列をコードで宣言した設定では `sdb deploy` を使えないので、できたファイルは自分でアップロードしてください。

スクリプトからは、次のように実行します。

```ts
import { build } from "static-db-builder/engine/parquet/internals"
import config from "./sdb.config.ts"

await build(config)
```

この設定には、次の項目を書けます。

| 項目 | 内容 |
|---|---|
| `source` | [元データ](config.md#元データ)。手元の DuckDB のデータベースを読むときは `{ catalog: "./items.db", version: "local" }` と書く。データベースの中身を変えたら `version` も変える |
| `table` | 検索を付けるテーブル |
| `auxiliary` | 検索のほかに、アプリで使うテーブル |
| `documents` | `inverted()` で、文書の数を数えるテーブル。省略すると、文書を表す列の値の種類を数える |

`fdl()` に `^2` のようなバージョンの範囲を書くと、データセットに互換のない変更があっても、範囲を変えるまでは前のバージョンを使います。バージョンが取り下げられているときや、保存期間が過ぎているときは、ビルドが止まります。

### CSV と Parquet で同じ検索を使う

列をコードで宣言するときは、CSV の列はすべて文字列として読みます。`001` のような ID の先頭のゼロも残ります。空欄のある列は、`nullable(text())` と宣言します。次の例は、列が `id,title,category` の CSV を読みます。

```ts
// sdb.config.ts
import { table, text } from "static-db-builder"
import { contains, exact, parquet, prefix } from "static-db-builder/engine/parquet/client"
import { csv } from "static-db-builder/source/csv"
import { workersAssets } from "static-db-builder/host/workers-assets"

const items = table({ id: text(), title: text(), category: text() })
export default {
  source: csv("./items.csv"),
  indexes: { items: parquet(items, {
    byId: exact(items.id),
    suggest: prefix(items.title),
    search: contains(items.title, { filterBy: items.category }),
  }) },
  destination: {
    host: workersAssets(), path: "data", manifest: "manifest.json", pin: { bundled: true },
  },
  outDir: "./dist",
} as const
```

Parquet を読むときは、`source` を `input("./items.parquet")` に変え、`import { parquet as input } from "static-db-builder/source/parquet"` を追加します。検索の呼び方は、どちらも同じです。

```ts
await db.items.byId("001")
await db.items.suggest("東京")
await db.items.search("地図", { where: { category: "案内" } })
```

- CSV の列を数値などで読むときは、`csv("./items.csv", { types: { price: "BIGINT" } })` のように DuckDB の型を書き、`price: bigint()` と宣言します。
- `contains` で [`select`](search.md#一部の列だけを返す) を使うときは、`contains` と同じパスから `containsSelect` を import し、`containsSelect(items.title, [items.id])` と書きます。`normalize`、`tokenize`、`position`、`order` は 3 つ目の引数に書きます。
- 複数のテーブルがあるときは、`source: parquet({ items: "items.parquet", cities: "cities.parquet" })` と `table: "items"` を書きます。ほかのテーブルは、`auxiliary` と `documents` で使えます。
- ビルド中は、元データのファイルを変更しないでください。
- 元データのコピーが `.sdb/sources/` に残ります。公開しない行も入っているので、`.sdb/` を Git に入れたり、デプロイしたりしないでください。

### Parquet のファイルを直接指定する

元データの関数を使わずに、Parquet のファイルの一覧とバージョンを書くこともできます。ファイルの内容を変えたら、`version` も変えてください。

```ts
const source = { files: ["./part-b.parquet", "./part-a.parquet"], version: "v1" }
const indexes = {
  byLabel: exact<string, Item>("label", { key: q => q, accept: () => true }),
}
await build({ source, indexes, destination, outDir: "./dist" })
```

- 列の名前、順番、型は、すべてのファイルで同じにします。
- `columns` に列の型を書くと、ファイルの型と違うときにビルドが止まります。
- `schema`、`table`、`documents`、`auxiliary` は使えません。
- `exact` で検索する列は、文字列にします。
- 値が同じ行は、書いたファイルの順に、ファイルの中の順で返ります。`order` を書くと、その順番が優先されます。

## ファイルの分け方

SDB は、1 回の検索で読む量を小さくし、ファイルの数を置く場所の上限に収めるように、行をファイルに分けます。この節では、その規則を説明します。値の多くは SDB が決めた目安で、リリースのたびに変わることがあります。

### 完全一致

検索する値のハッシュで、どのファイルに行を入れるかを決めます。アプリは同じ計算をして、該当するファイルを 1 つ読みます。

- 1 回に読む量の上限は 64 KiB です。`sdb.config.ts` の `limits.maxReadBytes`（コードで宣言するときは `destination.limits`）で変えられます。1 つの値の行だけで上限を超えるときは、その値の行のサイズを上限にします。
- 1 ファイルの平均は、上限の 4 分の 1 を目安にします。分ける数は 2 のべき乗です。
- 全体のサイズは、Parquet ではファイルのサイズから、ほかの元データでは先頭の 65,536 行までを圧縮したサイズから見積もります。`rows` に行数を書くこともできます。
- ファイルが上限を超えたときは、行の多い値を専用のファイルに移します。番号は、manifest の `large` に記録します。それでも上限に収まらないときは、ビルドが止まります。

必要なファイルの数が、置く場所の上限を超えるときは、次のようにします。

- ファイルの一部を読める場所では、平均 1 MiB のファイルにまとめ、値の順に 2,048 行ずつの区切りを作ります。区切りの位置は manifest に記録します。アプリは、必要な区切りだけを 1 回で読みます。アプリの `createClient` に `files` を渡しているときは、`range` も渡してください。
- 一部を読めない場所では、上限の数までファイルを減らします。1 回に読む量が上限を超えるときは、ビルドが止まります。

[指定したインデックスとの比較](../guides/check.md#指定したインデックスと比較する)を設定すると、すべての検索結果が同じで、読む量、読む回数、往復の回数の合計と 95 パーセンタイルが、どれも増えないときだけ、新しいインデックスに置き換えます。

### 文字列のハッシュ

文字列の値は、[Iceberg の bucket 変換](https://iceberg.apache.org/spec/#bucket-transform-details)でファイルに分けます。17 個に分けたときは、manifest に `"hash": "bucket[17]"` と記録します。数字だけのコードも文字列として扱うので、先頭のゼロは残ります。

### contains と inverted

`contains` と `inverted` は、言葉の一覧（辞書）と、言葉ごとの行（転置テーブル）の 2 種類のファイルを作ります。どちらも、言葉のハッシュでファイルに分けます。次の説明では、1 回に読む量の目安（既定は 64 KiB）を B とします。

| ファイル | 1 ファイルの平均の目安 |
|---|---|
| 辞書 | B ÷（2 × `termsPerQuery`）。`contains` と、`termsPerQuery` が 1 のときは B ÷ 8 |
| 転置テーブル | B ÷ 8 |

- 行の多い言葉は、行の多い順に、専用のファイルに移します。対象は、行のサイズが B ÷ 4 を超える言葉です。番号は、manifest の `large` に記録します。
- 専用のファイルのサイズが B を超える言葉は、`filterBy` の値でさらに分けます。文書の数が `unfilteredDf` 以下の言葉は、絞り込みなしで読むことがあるので、分けません。`contains` では、`unfilteredDf` が 1 のときと同じです。
- 絞り込みで読むファイルの番号は、manifest の `filtered` に記録します。空欄の行は別のファイルに入ります。読んだあとに列の値も確認するので、条件に合わない行は返りません。
- ファイルの数が足りないときは、分ける数を減らします。1 回に読む量は B を超えることがありますが、置く場所の上限は超えません。
- 行のないファイルは作りません。manifest の `empty` に記録し、アプリは読まずに 0 行を返します。
- テーブルごとのファイルの数は、manifest の `allocation` に記録します。
- `select` を書いた `contains` は、1 つの言葉を 1 行にまとめ、行の代わりに言葉の位置を入れます。

### ファイル枠を確認する

ビルドで使ったファイルの数は、`build(config)` の返り値と、ビルドのログの `SDB audit` の行にある `fileBudget` で確認できます。

| 項目 | 内容 |
|---|---|
| `limit` | ファイルの数の上限 |
| `used` | 使ったファイルの数。manifest も含む |
| `constrained` | 上限のために、分ける数を減らしたテーブル。`requested` は上限がないときの数、`planned` は実際に使った数 |
| `queries` | 検査で実行したクエリの数 |

ファイルの数は、必要な数が少ないテーブルから順に割り当てます。設定に書いた順番は関係ありません。テーブルごとの数は `engines.parquet.allocation`、前方一致のファイルの一覧の数は `engines.parquet.directories` にあります。

### 前方一致

行を検索する列の順に並べ、続いた行を同じファイルに入れます。値が同じ行は `order` の順に並べます。順番をいつも同じにするには、`order` の最後に、値が重ならない列を書いてください。検索する列には、空欄を入れられません。

各ファイルの最初と最後の値を書いた一覧を作ります。アプリは一覧を読み、入力に合うファイルだけを読みます。一覧の置き方は、次の 3 つから SDB が選びます。

| 置き方 | 選ぶ場合 |
|---|---|
| manifest の中 | 一覧が小さく、別のファイルにしても最初に読む量が減らない |
| 別の 1 ファイル | 別のファイルにすると、最初に読む量が減る |
| 複数のファイル | 分けると、最初に読む量が 1,000,000 バイトより多く減る |

1,000,000 バイトは、通信の 1 往復を 50 ミリ秒、1 秒に送れる量を 20,000,000 バイトとして計算した値です。自分で選ぶときは、`prefix("name", { layout: { fileList: "paged" } })` のように書きます。[`sdb optimize`](../guides/optimize.md) で比較することもできます。

`layout.buckets` を減らすと、多くの行に合う入力では読む回数が減り、ほかの入力では読む量が増えます。

最初の検索までの往復の回数は、次のとおりです。その後の検索では、行のファイルだけを読みます。一覧を複数のファイルに分けたときは、必要な部分を読むために 1 往復増えることがあります。

| manifest | 一覧 | 往復の回数 |
|---|---|---|
| アプリに含める | manifest の中 | 1 |
| アプリに含める | 別のファイル | 2 |
| ストレージから読む | 別のファイル | 3（使用中のバージョンの確認を含む） |

アプリと一緒に公開したインデックスで、`createClient` に `manifest` を渡さないときは、先に `manifest.json` を読みます。そのため、上の 2 行より 1 往復増えます。

比較の数値は `engines.parquet.directoryCosts` にあります。`inlineBytes` は manifest の中に置く場合、`externalBytes` は別のファイルに置く場合、`splitBytes` は分ける場合のバイト数です。`chosen.reason` は選んだ理由です。

指定したインデックスと比較するときは、どの検索でも往復の回数が増えないことを確認します。読む回数が増えてよいのは、並行して読み、その検索で読む量が減る場合だけです。

短い入力で多くの行が見つかり、上位の数件だけを表示するときは、先に順位を計算したテーブルを作ると、読む量を減らせます。`auxiliary: { ranked: lookup("key", { order: ["rank"] }) }` と書き、アプリで `db.ranked.get(key)` を呼びます。すべての行を使うテーブルは、`all("code")` のように並べる列を書きます。どちらも `static-db-builder/engine/parquet/internals` から import します。

### ストレージへの保存を自分で書く

`sdb deploy` が対応していないストレージに置くときや、列をコードで宣言しているときは、ファイルを保存する関数を、ビルドの結果の `publish` に渡します。

```ts
import { objectStorage } from "static-db-builder/host/object-storage"

// 公開側。config.destination は host: objectStorage() で入力のバージョンを固定しておく
const built = await build(config);
if (!built.publish) throw Error("Object storage host required");
await built.publish(put);

// アプリ側。files は同じルートから読む
const db = await createClient({
  indexes, destination: { host: objectStorage(), path: "data", manifest: "v.json", pin: { current: true } },
}, { files });
```

- 保存する関数は、失敗したら必ず例外を投げるようにします。
- 1 つのインデックスに 1 つのフォルダを使い、2 つの場所から同時に公開しないでください。
- `publish` は、すべてのファイルを `builds/<revision>/` に保存してから、使用中のバージョンを `current.json` に書きます。`buildProject()` でビルドしたときは、`current/<番号>.json` に書きます。
- アプリは、最初に `current.json` を 1 回読み、そのバージョンのファイルを読みます。決まったバージョンを読むときは、`pin: { version }` と書きます。

### 圧縮

ファイルは zstd で圧縮します。レベルは、`filterBy` を使う転置テーブルでは 9、ほかでは 3 です。保存する量を減らすには、レベルを上げます。

```ts
byId: exact("id", { layout: { zstdLevel: 9 } })
```

- 1 から 22 の整数を書きます。使った値は、manifest の `zstd` に記録します。
- 列をコードで宣言するときは、ビルドの設定に `tables: { labels: { layout: { zstdLevel: 9 } } }` と書きます。
- ファイルの一部だけを読む形にしたテーブルでは、指定できません。

### 形式の番号

ファイルの形式には番号が付いています。アプリは、自分が知っている番号のインデックスだけを開きます。

| 場所 | 対象 |
|---|---|
| `manifest.json` の `format` | SDB が読む項目。今は 6 |
| `manifest.json` の `engines.<名前>.format` | 1 つのエンジンのファイルとメタデータ |
| `current/<番号>.json` の `format` | 使用中のバージョンを示すファイル |
| `versions/<番号>/<revision>.json` の `format` | アップロードしたバージョンの記録 |

SDB を更新して番号が変わったときは、次のようにします。

1. `npx sdb build` を実行します。実行するまで、`sdb deploy` はエラーで止まります。
2. インデックスとアプリをデプロイします。それまでは、公開中のアプリは前のバージョンを読み続けます。

- 前の形式のバージョンに戻すときは、そのバージョンをアップロードしたときの SDB で `sdb versions deploy` を実行します。
- `sdb versions prune` は、公開中のアプリが使っているバージョンを消しません。前の SDB で公開したアプリでも同じです。
- 複数のプロジェクトがバケットの同じフォルダにデプロイしているときは、すべてのプロジェクトの SDB を同時に更新してください。更新していないプロジェクトでは、`sdb deploy` と `sdb versions` がエラーになることがあります。公開中のアプリは動き続けます。

### ファイルの配置

```text
manifest.json
<ビルド>/<エンジン>/<テーブル>/<検索>/...
```

- `<ビルド>` は、manifest の `revision` の先頭 16 文字です。`sdb deploy` では `builds/<revision>/` になり、manifest もその中に置きます。
- Parquet のエンジンのファイル名は、`0.parquet`、`1.parquet` のような番号です。`all()` と `query()` は、`<テーブル>/<検索>.parquet` という 1 つのファイルを書きます。
- 前方一致のファイルの一覧を別のファイルに置くときは、検索のフォルダの `list.0.json`、`list.1.json` のようなファイルになります。
- `contains` と `inverted` は、検索のフォルダの下に `terms`、`rare`、`hot` のフォルダを作ります。`tokenize: "trigram"` の場合や、`normalize` が空でない場合は、その設定の名前のフォルダを間に挟みます。`select` を指定した `contains` が作るのは `rare` だけで、`places` で始まる名前のフォルダに入ります。
- 大文字と小文字だけが違う名前を、2 つのテーブルや、1 つのテーブルの 2 つの検索に付けることはできません。大文字と小文字を区別しないファイルシステムでは、同じファイルになるためです。
