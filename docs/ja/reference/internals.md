---
description: コードによる列スキーマ宣言、低レベル Parquet API、インデックスの分割方式、フォーマットバージョン、独自のアップロード処理。
sidebar:
  order: 10
---

# 内部構造と低レベル API

このページでは、コードによる手動スキーマ宣言、低レベル Parquet テーブル API、インデックスの分割方式、フォーマットバージョン、および独自のアップロード処理について説明します。

- [コードで列を宣言する](#コードで列を宣言する): `sdb.generated.ts` を使わずビルドとアプリで型付きテーブル宣言を共有する
- [低レベルのテーブル宣言](#低レベルのテーブル宣言): 独自のキー抽出関数や行フィルタ関数を記述する
- [インデックスの分割方式](#インデックスの分割方式): Parquet ファイルの分割方針、ファイル枠、フォーマットバージョン
- [独自のアップロード処理を書く](#独自のアップロード処理を書く): カスタムのアップロード関数でバージョン管理付きビルドを公開する

## コードで列を宣言する

`sdb build` による型推論と `sdb.generated.ts` 生成を使わず、テーブルスキーマをコードで明示してビルドとアプリで共有できます。

```ts
// search-spec.ts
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
    host: workersAssets(),
    pin: { bundled: true }, // アプリ同梱は { bundled: true }、バージョン管理デプロイは { current: true }、固定指定は { version }
    path: "data",
    manifest: "manifest.json",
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

`sdb build` を実行すると `dist/data` にインデックスが出力されます。アプリでは `createClient` で開きます。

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

| 関数 | ランタイム型 | 補足 |
|---|---|---|
| `text()` | `string` | |
| `integer()`、`real()` | `number` | |
| `bigint()` | `bigint` | 符号付き 64 ビット |
| `boolean()` | `boolean` | |
| `date()` | `Date` | UTC 0 時 |
| `timestamp()` | `Date` | ミリ秒精度（より細かい値があるとビルドが失敗） |
| `bytes()` | `Uint8Array` | BLOB 列（検索・絞り込み・並べ替え不可） |
| `struct({ name: text(), size: integer() })` | オブジェクト | STRUCT 列（各フィールドは `null` になり得る。検索・絞り込み・並べ替え不可） |
| `list(text())` | 配列 | `struct()` と組み合わせ可能 |
| `nullable(text())` | `string \| null` | `null` を許容する列 |

- 元データの全列を宣言してください。列不足、型不一致、非 `nullable()` 列の `null` があるとビルドが失敗します。
- `exact()` と `prefix()` で検索する列に `null` は含められないため、あらかじめ元データから除外してください。
- `sdb optimize` が提案する `layout` はビルド設定に `tables: { byId: { layout: { buckets: 16 } } }` のように記述します。

地理空間条件や配列の例は[サンプル集](https://github.com/udus122/static-db-builder/tree/main/examples)を参照してください。

## 低レベルのテーブル宣言

キー抽出や絞り込み条件を関数で記述する場合は `static-db-builder/engine/parquet/internals` の低レベル API を使用します（内部 API のためリリースごとに変更される可能性があります）。

```ts
// search-spec.ts
import { exact } from "static-db-builder/engine/parquet/client"
import { type Destination } from "static-db-builder/engine/parquet/internals"
import { workersAssets } from "static-db-builder/host/workers-assets"

type Item = { id: string; label: string; category: string }
type Query = { value: string; categories: Set<string> }

export const indexes = {
  byLabel: exact<Query, Item>("label", {
    key: (q) => q.value,
    order: ["id"],
    accept: (q, row) => q.categories.has(row.category),
  }),
}
export const auxiliary = { categories: { kind: "plain", order: ["category"] } } as const
export const destination: Destination = {
  host: workersAssets(),
  path: "data",
  manifest: "meta.json",
  pin: { bundled: true },
}
```

検索名（`byLabel` など）はすべてのテーブルを通して一意にする必要があります。

### 前方一致の例

```ts
import { prefix } from "static-db-builder/engine/parquet/client"
import { createTableClient } from "static-db-builder/engine/parquet/internals"
import manifest from "./out/data/v.json" with { type: "json" }

const indexes = { suggest: prefix("labels", "label", { order: ["id"] }) }
// files(path) は同じバージョンのファイルを ArrayBuffer で返す
const db = await createTableClient({ indexes, destination }, { files, manifest })
const rows = await db.suggest("東")
```

### インデックスを開く

低レベル宣言のインデックスは `createTableClient` で開き、ビルド時と同じ `indexes`、`auxiliary`、`destination` を渡します。

```ts
import { createTableClient } from "static-db-builder/engine/parquet/internals"
import { indexes, auxiliary, destination } from "./search-spec.ts"

const db = await createTableClient({ indexes, auxiliary, destination }, { files })
const rows = await db.byLabel({ value: "sample", categories: new Set(["guide"]) })
const categories = await db.categories.all<{ category: string }>()
```

- `files` と `range` の仕様は [`createClient` のオプション](client.md#オプション)と同じです。
- Cloudflare Workers ではリクエストごとに生成し、`loadManifest({ destination }, { files })` の結果を `manifest` に渡すと manifest の読み取り回数を抑えられます。
- `Item` などの行型は実行時にデータと照合されません。

短い前方一致クエリで多数の行がヒットし上位のみ表示したい場合は、`static-db-builder/engine/parquet/internals` の `lookup()` や `all()` で事前計算した補助テーブルを作成できます（例: `auxiliary: { ranked: lookup("key", { order: ["rank"] }) }` を `db.ranked.get(key)` で参照、全行参照には `all("code")` を使用）。

### プランナーを差し替える

プランナーはファイルの分割方針とクエリ時の参照ファイルを制御します。差し替える場合はビルドとアプリの両方に同じ `planner` を渡します。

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

| 項目 | 説明 | 渡す先 |
|---|---|---|
| `plan` | ファイル分割計画を決定する | ビルド・アプリ |
| `open` | クエリ時に読むファイルを解決する | ビルド・アプリ |
| `verify` | 計画と manifest の整合性を検証する | ビルド・アプリ |
| `write` | ファイルを書き出す（既定値: `defaultPlanner.write`） | ビルドのみ |

変更できるのは Parquet ファイルの分割方式のみで、ファイル形式と manifest 形式は変更できません。

## ビルドする

共通の宣言ファイルを `sdb.config.ts` から import します。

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

`sdb.config.ts` があるディレクトリで `npx sdb build` を実行します（拡張子なし import など Node.js が直接実行できない TypeScript を使う場合は `tsx` をインストールしてください）。失敗時は前回のインデックスが残ります。手動スキーマ設定では `sdb deploy` を使えないため、手動アップロードまたは [`publish()`](#独自のアップロード処理を書く) を利用してください。

スクリプトからは `build()` を呼びます。

```ts
import { build } from "static-db-builder/engine/parquet/internals"
import config from "./sdb.config.ts"

await build(config)
```

| 設定 | 説明 |
|---|---|
| `source` | [元データ](config.md#元データ)、またはローカル DuckDB 用の `{ catalog: "./items.db", version: "local" }`（データ更新時は `version` も変更） |
| `table` | `indexes` の対象テーブル名 |
| `auxiliary` | アプリから参照する追加テーブル |
| `documents` | `inverted()` で文書数を数えるテーブル（省略時は `document` 列のユニーク値数） |

`fdl()` に `^2` などの互換範囲を指定すると、非互換変更があっても範囲を変えるまで互換バージョンを維持します。指定バージョンが取り下げまたは期限切れの場合はビルドが失敗します。

### CSV と Parquet で同じ検索を使う

手動スキーマ宣言では CSV の全列を既定で文字列として読み込むため、`001` の先頭ゼロが保持されます。`null` を含む列は `nullable(text())` で宣言します。

```ts
// sdb.config.ts
import { table, text } from "static-db-builder"
import { contains, exact, parquet, prefix } from "static-db-builder/engine/parquet/client"
import { csv } from "static-db-builder/source/csv"
import { workersAssets } from "static-db-builder/host/workers-assets"

const items = table({ id: text(), title: text(), category: text() })
export default {
  source: csv("./items.csv"),
  indexes: {
    items: parquet(items, {
      byId: exact(items.id),
      suggest: prefix(items.title),
      search: contains(items.title, { filterBy: items.category }),
    }),
  },
  destination: {
    host: workersAssets(),
    path: "data",
    manifest: "manifest.json",
    pin: { bundled: true },
  },
  outDir: "./dist",
} as const
```

Parquet に切り替える場合は `source` を `input("./items.parquet")`（`import { parquet as input } from "static-db-builder/source/parquet"`）に変えるだけで、クエリ呼び出しはそのまま動作します（`db.items.byId("001")`、`db.items.suggest("東京")`、`db.items.search("地図", { where: { category: "案内" } })`）。

- CSV の列を数値等で読む場合は `csv("./items.csv", { types: { price: "BIGINT" } })` と指定し、宣言も `price: bigint()` に揃えます。
- [`select` 付き `contains`](search.md#一部の列だけを返す) は `static-db-builder/engine/parquet/client` の `containsSelect` を使い、`containsSelect(items.title, [items.id], { normalize, tokenize, position, order })` と記述します。
- 複数テーブルを扱う場合は `source: parquet({ items: "items.parquet", cities: "cities.parquet" })` と `table: "items"` を指定し、他テーブルを `auxiliary` や `documents` で参照します。
- ビルド中は元データファイルを変更しないでください。元データのスナップショットが `.sdb/sources/` に残るため、`.sdb/` は Git に含めたりデプロイしたりしないでください。

### Parquet のファイルを直接指定する

元データ関数を使わず Parquet ファイル配列と手動の `version` を直接指定することもできます（ファイル内容を変えたら `version` も更新してください）。

```ts
const source = { files: ["./part-b.parquet", "./part-a.parquet"], version: "v1" }
const indexes = {
  byLabel: exact<string, Item>("label", { key: (q) => q, accept: () => true }),
}
await build({ source, indexes, destination, outDir: "./dist" })
```

全ファイルで列名・順序・型を一致させる必要があります（任意で `columns` で検証可能）。この形式では `schema`、`table`、`documents`、`auxiliary` は使えず、`exact` の検索列は文字列に限られます。同値行は `order` 未指定時はファイル順になります。

## インデックスの分割方式

SDB はクエリあたりの読み取りデータ量を `limits.maxReadBytes`（既定値 `64 KiB`）以下に抑えつつ、配信先の `maxFiles` と `maxFile` 上限内に収まるよう Parquet インデックスを分割します。具体的なしきい値や内部ディレクトリ構成は実装詳細であり、リリースごとに変更される場合があります。

- **`exact()`**: 検索キーのハッシュで分割します（文字列は [Iceberg の bucket 変換](https://iceberg.apache.org/spec/#bucket-transform-details)を使い先頭ゼロを保持）。行数が偏って上限を超えるキーは専用ファイルに分離し manifest に記録します。HTTP Range リクエスト対応の配信先でファイル数が `maxFiles` を超える場合は、manifest にオフセットを記録した大きめの部分読み取りファイルへフォールバックします。
- **`prefix()`**: 検索対象列でソート（同値行は `order` 順。順序を確定させるため末尾に一意な列を置くのが推奨）して連続範囲ごとに分割します。各ファイルの先頭・末尾キーの一覧はサイズに応じて manifest 内、単一の別ファイル、または分割ファイルに保存されます（`layout.fileList` で明示可能）。
- **`contains()`・`inverted()`**: トークンのハッシュで分割した辞書ファイルと転置テーブルに分けて保存します。出現頻度が高いトークンは専用ファイルへ分離し、`filterBy` 設定時に `unfilteredDf` を超える大きいトークンは絞り込み値ごとにさらに分割します。空のファイルは出力せず manifest に記録することで読み取りなしで空配列を返します。`select` 付き `contains` は行全体ではなく一致位置をコンパクトに格納します。
- **圧縮と配置**: Parquet ファイルは Zstandard で圧縮されます（`layout.zstdLevel` は `1`〜`22`、既定値は `filterBy` 付き転置テーブルが `9`、その他が `3`。部分読み取りテーブルでは指定不可）。ファイルは `manifest.json` とともに `<build>/<engine>/<table>/<search>/`（バージョン管理デプロイでは `builds/<revision>/`）以下に配置されます。大文字・小文字のみ異なるテーブル名や検索名は使えません。

### ファイル枠を確認する

ビルドで使用したファイル数の内訳は、`buildProject()` / `build()` の返り値またはビルドログの `SDB audit` 行にある `fileBudget` で確認できます。

| 項目 | 説明 |
|---|---|
| `limit` | 許容される最大ファイル数 |
| `used` | manifest を含む使用済みファイル数 |
| `constrained` | 上限により分割数を抑えたテーブル（`{ requested, planned }`） |
| `queries` | 検証で実行したクエリ数 |

ファイル枠は設定順に関係なく必要数の少ないテーブルから優先配分されます。テーブルごとのファイル数は `engines.parquet.allocation`、前方一致のディレクトリファイル数は `engines.parquet.directories` に記録されます。

### フォーマットバージョン

manifest とバージョン管理ファイルには整数のフォーマットバージョンが記録され、クライアントは自身が対応するバージョンのみを開きます。

| 場所 | 対象 |
|---|---|
| `manifest.json` の `format` | manifest 全体の構造 |
| `manifest.json` の `engines.<名前>.format` | 各エンジンのファイルとメタデータ |
| `current/<番号>.json` の `format` | 使用中バージョンを指すファイル |
| `versions/<番号>/<revision>.json` の `format` | アップロード済みバージョンの記録 |

SDB の更新でフォーマットバージョンが上がった場合の手順:

1. `npx sdb build` を実行する（実行するまで `sdb deploy` はエラーで停止）。
2. 新しいインデックスと更新したアプリをデプロイする（完了まで公開中アプリは旧バージョンを読み続ける）。

- 旧フォーマットのバージョンへ戻す場合は、そのバージョンをアップロードした SDB で `sdb versions deploy` を実行してください。
- `sdb versions prune` は旧版 SDB で公開中のアプリが参照しているバージョンも保持します。
- 複数プロジェクトが同じバケットプレフィックスにデプロイしている場合は、すべてのプロジェクトで同時に SDB を更新してください（公開中アプリは動作し続けますが、未更新の CLI はエラーになることがあります）。

## 独自のアップロード処理を書く

`sdb deploy` 非対応のストレージへ配信する場合や手動スキーマ宣言を使う場合は、ビルド結果の `built.publish(put)` に保存関数を渡します。

```ts
import { objectStorage } from "static-db-builder/host/object-storage"
import { createTableClient } from "static-db-builder/engine/parquet/internals"

// 公開側（config.destination には host: objectStorage() を指定）
const built = await build(config)
if (!built.publish) throw Error("Object storage host required")
await built.publish(put)

// アプリ側（files は同じルートから読む）
const db = await createTableClient(
  {
    indexes,
    destination: {
      host: objectStorage(),
      path: "data",
      manifest: "v.json",
      pin: { current: true },
    },
  },
  { files },
)
```

- `put` はアップロード失敗時に必ず例外をスローしてください。
- インデックスごとに専用ディレクトリを分け、複数箇所からの同時公開は避けてください。
- `publish()` は全ファイルを `builds/<revision>/` に保存してから `current.json`（`buildProject()` では `current/<番号>.json`）を更新します。
- `pin: { current: true }` を指定したクライアントは起動時に `current.json` を 1 回読みます。特定リビジョンに固定する場合は `pin: { version }` を指定してください。
