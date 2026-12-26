---
description: 列をコードで宣言する低水準の API と、ファイルの分け方・manifest・読み方の仕組み。
sidebar:
  order: 9
---

# 仕組みと低水準の API

このページは、`sdb.config.ts` に検索を書く方法（[はじめに](../getting-started.md)）では足りないときに読みます。次の 3 つを説明します。

- 列と検索をコードで宣言し、ビルドとアプリで同じ宣言を使う方法
- 検索の条件を関数で書く、低水準のテーブルの宣言
- SDB がインデックスのファイルをどう分け、アプリがどう読むか

ここに書いた設定の多くは、SDB が自動で決める値を上書きするものです。上書きしなくても、デプロイ先の上限に収まるように分けます。

## コードで列を宣言する

生成したファイルを使わずにビルドとアプリで列の型を共有したい場合や、検索の条件を関数で書く場合は、列をコードで宣言します。

`search-spec.ts` に列と検索を書き、ビルドとアプリで共有します。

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

`sdb build` で作った `dist/data` をサイトに置きます。ブラウザでは次のように呼びます。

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

- `integer()` と `real()` は number、`bigint()` は符号付き64ビットの bigint、`text()` は string、`boolean()` は boolean です。`date()` は UTC 零時の Date、`timestamp()` はミリ秒精度の Date です。ミリ秒未満の値はビルドで拒否します。`bytes()` は Uint8Array で、BLOB の列から作ります。`bytes()` の列は、検索のキー、`where` の条件、並べ替えのキーに使えません。
- `struct({ name: text(), size: integer() })` はオブジェクトで、STRUCT の列から作ります。構造体の中に配列やほかの構造体を入れられ、配列の中に構造体も入れられます。構造体のフィールドは NULL を許します。`struct()` の列は、検索のキー、`where` の条件、並べ替えのキーに使えません。
- 生成ファイルは、前回のビルドの列の順序を保ちます。元データの列の順序だけが変わった場合、生成ファイルは変わりません。デプロイ済みのアプリは、インデックスの新しいバージョンを読み続けます。
- `nullable(list(nullable(text())))` は `(string | null)[] | null` です。完全一致と前方一致のキーに NULL がある場合は入力側で除きます。
- ビルドは入力テーブルの全列を照合します。列の追加・削除、型違い、許容していない NULL は、入力を変換するか宣言を修正してから再実行してください。未対応の型は取り込み前に変換します。
- 分割数を試す場合は、検索に `exact("id", { layout: { buckets: 16 } })` のように書きます。列をコードで宣言する場合は、`tables: { byId: { layout: { buckets: 16 } } }` をビルド設定に追加します。警告と `engines.parquet.bucketOverrides.byId` に既定値と指定値が出ます。ファイル枠と読取上限の検査は同じです。前方一致の検索では、`buckets` は並べた行を分けるファイルの数です。少なくすると、多くの行に一致する接頭辞の読み取り回数が減り、ほかの接頭辞が読む量は増えます。

[3 つのサービスの例](https://github.com/queria-io/static-db-builder/tree/main/examples) では地域条件や配列も扱います。

## 低水準のテーブルの宣言

以下の関数は `static-db-builder/engine/parquet/internals` にあります。この入口は Parquet のエンジンを構成する部品を公開していて、どのリリースでも変わることがあります。これらを使った低水準のテーブル宣言は createTableClient で開きます。通常の検索は上のエンジン宣言と createClient を使います。Parquet のインデックス名は物理テーブルの名前にも使うため、グループをまたいで一意にしてください。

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

ビルドはビルド時だけ実行します。Worker は設定のうち検索宣言とデプロイ先を共有し、`createTableClient` でクライアントを作ります。

```ts
import { createTableClient as createClient } from "static-db-builder/engine/parquet/internals"
import { indexes, auxiliary, destination } from "./search-spec.ts"

const db = await createClient({ indexes, auxiliary, destination }, { files })
const rows = await db.byLabel({ value: "sample", categories: new Set(["guide"]) })
const categories = await db.categories.all<{ category: string }>()
```

`files` はデプロイ先の相対パスを受け、ファイルの ArrayBuffer を返す関数です。ファイルが無ければ null、通信エラーなら例外を返します。行の無い区画のファイルは要求しないので、null が返ると検索は `Missing index file` のエラーになります。全体読みの Zstd 展開はプランナーが担当します。部分読みでは `range(path, offset, length)` を追加します。

クライアントは manifest を一度開き、検索の間はそのバージョンを使います。Worker ではリクエストごとに作ります。manifest を再利用する場合は `loadManifest({ destination }, { files })` の完了値を `manifest` として渡します。テーブルの列情報はビルドで manifest に記録し、ファイルを読むときに照合します。TypeScript の行型と実データの一致は保証しません。前回のバージョンと列を比較するには検索比較を設定します。

### プランナーを差し替える

既定の設定で、プランナーがキーのハッシュ分割、グループの値をそのまま使う分割、キー順の行グループと範囲取得を扱います。変更する場合は同じ `planner` をビルドと読み手の両方に渡します。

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

`planner.open` で読み先の決定、`planner.verify` で manifest との照合も差し替えられます。書き出しを変える場合はビルド側だけで `planner: { ...planner, write }` を設定します。既定の書き出しは `static-db-builder/engine/parquet/internals` の `defaultPlanner.write` です。現在の差し替え範囲は同じテーブル・manifest 契約を使う Parquet の配置です。

## ビルドする

ビルドは Node.js 22.18 以降で実行します。SDB を Git のコミットから入れる場合は、読めるコミットを指定してください。インストールのときに `prepare` が `dist` を作ります。

ビルドの設定は Node.js で読みます。Worker と共有する検索の宣言は、上の例のように別のファイルに置き、ビルドの設定から読み込みます。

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

`sdb.config.ts` があるディレクトリで実行します。お使いの Node.js で読める TypeScript を使います。拡張子を省略した import などを使う場合はプロジェクトに `tsx` を入れてください。インストールされていれば自動的に読み込みます。

```sh
npx sdb build
```

設定の default export をそのまま `build(config)` に渡します。成功するとファイル数とバイト数を表示します。検査に失敗すると前の出力を残して異常終了します。列をコードで宣言する設定は `sdb deploy` に対応していないので、出力は自分でアップロードしてください。

既存のスクリプトからも同じ処理を呼べます。

```ts
import { build } from "static-db-builder/engine/parquet/internals"
import config from "./sdb.config.ts"

await build(config)
```

- `fdl(url)` は、FDL v2 のデータセットの最新バージョンを、Iceberg のカタログから読みます。`fdl(url, { version })` には、`2.0.1` のような番号、`^2` のような範囲（互換のあるいちばん新しいバージョン）、commit の ID のどれかを指定します。範囲で指定すると、データセットに互換のない変更があっても、範囲を変えるまで索引には入りません。`npm install -D @queria-io/fdl` で FDL.js を入れておきます。期限切れや取り下げの場合は処理を止めます。バージョン固定先の指定があれば、そのバージョンと一致する必要があります。
- ローカルの DuckDB のデータベースを読む場合は、`source` に `{ catalog: "./items.db", version: "local" }` を指定します。
- table は全インデックスに共有する入力テーブルです。転置インデックスの文書数には文書 ID の異なり数を使います。別のテーブルの行数を使う場合は documents にテーブル名を指定します。既存の出力用のテーブルは auxiliary に渡せます。
- 毎回、デプロイ先の上限と列の型を確認します。Workers 用は manifest を含めて 95,000 ファイル、各 25 MiB までです。出力ファイルの型とハッシュを読み、manifest に記録します。容量の増加率と分割の偏りで停止する処理はありません。
- 全行の照合と再現性の確認は SDB のテスト用 CI（`CI=true SDB_CI_REPRODUCE=1`）で行います。通常は 1 回生成します。

### CSV と Parquet で同じ検索を使う

次の例はヘッダーが `id,title,category` の CSV 用です。ID の先頭ゼロを保持するため、CSV の列は既定ですべて文字列で読み、空欄は NULL として扱います。欠損を許す列は `nullable(text())` と宣言します。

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

同じ3列が文字列の Parquet なら、入力元を `import { parquet as input } from "static-db-builder/source/parquet"` と `input("./items.parquet")` に替えます。数値や日付などは Parquet の型を保ちます。`sdb build` 後の呼び方は同じです。ブラウザではインデックスとデプロイ先の宣言だけを共有し、ビルド用のインポートを含めません。

```ts
await db.items.byId("001")
await db.items.suggest("東京")
await db.items.search("地図", { where: { category: "案内" } })
```

- 設定ファイルの `contains` の [`select`](search.md#共通の設定) は、ここでは別の関数です。`contains` と同じパスから `containsSelect` をインポートし、`containsSelect(items.title, [items.id])` と書きます。2 つ目の引数に返す列を、3 つ目の引数に `normalize`、`tokenize`、`position`、`order` を指定します。
- `csv("./items.csv", { types: { price: "BIGINT" } })` とすると、DuckDB が price だけを整数に変換します。検索の宣言には `price: bigint()` を使います。未指定の列は文字列のままです。指定は入力の全ファイルに適用されます。テーブルに名前を付けたときは、テーブルごとに指定します。列が見つからない場合や変換できない値がある場合は処理を止めます。
- 複数ファイルは `csv(["a.csv", "b.csv"])` の順に読みます。列名・順番・型が違えば止まります。複数のテーブルは `source: parquet({ items: "items.parquet", cities: "cities.parquet" })` と `table: "items"` を指定し、ほかのテーブルを `auxiliary` や `documents` で使えます。
- ローカルファイルは取り込み中に変更しないでください。取り込んだ Parquet とファイル順を含む一覧を `.sdb/sources/` に保存し、一覧の SHA-256 を入力のバージョンにします。CSV は変換後の内容を使います。同じ内容は再利用しますが、インデックスは毎回生成します。
- 入力の写しには公開対象外の行も含まれます。`.sdb/` は Git と配布対象から除外してください。`csv(path, { snapshotDir: "../private-inputs" })` で保存先を変えられます。過去のバージョンを自動削除しません。
- ほかの形式を読む場合は、[元データを読むプラグイン](plugins.md#元データを読むプラグイン)を参照してください。

### バージョンを自分で指定する既存の Parquet 入力

```ts
const source = { files: ["./part-b.parquet", "./part-a.parquet"], version: "v1" }
const indexes = {
  byLabel: exact<string, Item>("label", { key: q => q, accept: () => true }),
}
await build({ source, indexes, destination, outDir: "./dist" })
```

同じ列名・列順・型のファイルを配列順に読みます。パスは一つずつ指定します。空の配列と型の混在はエラーになります。`schema`、`table`、`documents`、`auxiliary` はカタログ入力用です。直接入力では `columns` を省略すると出力から型を記録します。想定する型との比較には `columns` を渡してください。

完全一致のキーは文字列です。他の列は DuckDB が Parquet として読み書きできる型のまま渡します。LIST などの入れ子も展開しません。同じキーでは先に指定したファイルの行から、ファイル内の順に返します。`order` を指定するとその並びを優先し、同順位なら入力順を保ちます。カタログでは読み出し時の順序が基準で、データの更新をまたぐ順序は保証しません。

## ファイルの分け方

### 完全一致

完全一致では `rows` を省くと、入力 Parquet の合計バイト数を使います。カタログから読む場合は先頭最大 65,536 行を Zstd 圧縮した標本から全体の容量を推定します。先頭の行幅が偏ると見積もりも偏ります。

完全一致の自動配置では、1 キーの読取上限を `max(64 KiB, そのキーだけの行の大きさ)` とします。分割の平均サイズは 64 KiB の 1/4 と単体サイズ上限の半分の小さい方を目安にします。64 KiB と 1/4 は仮の値です。

必要な分割数を 2 のべき乗に切り上げ、manifest と固定出力を除いたファイル枠を自動インデックス間で分けます。

- 枠内ならファイル全体を読みます。読取上限を超えた区画で、1 キーだけを通常の Zstd Parquet に書いてもフッター込みで上限を超える場合、そのキーだけ専用ファイルに移します。残りは元の区画に Parquet V2 エンコード（残りが 1 キーだけなら V1）で書き直します。なお上限を超える場合は、行数が最も多いキーが上限の 4 分の 1 以上（行数の割合からの見積もり）なら、そのキーも専用ファイルに移し、残りが上限に収まるまで繰り返します。そこまで大きいキーが無ければ、分割数が足りないのでビルドを止めます。manifest には `large[表名][キー]` に専用ファイルの番号だけを記録します。
- 枠を超えた場合、範囲指定ができないデプロイ先では枠内の分割数でファイル全体を読み、読取上限を守れなければ停止します。範囲指定ができる場合は平均 1 MiB を目安にまとめ、キー順に並べた Parquet を 2,048 行単位の行グループに分けます。manifest には各グループのキーの最小・最大、開始位置、長さ、復号に使うフッターを記録します。manifest の取得後は該当グループの連続範囲を 1 回で読みます。その範囲が上限を超えても、全行が同じキーなら許容します。他のキーを含むときはビルドを止めます。

`sdb.config.ts` の `limits.maxReadBytes`（低レベル API では `destination.limits`）で 64 KiB を変更できます。分離後もデプロイ先の `maxFiles` と `maxFile` は守ります。複数のキーを検索する API 全体には、1 キーの上限を適用しません。

[前回のインデックスとの比較](../guide/check.md#指定したインデックスと比較する)を設定した自動配置では、全応答が一致し、読取量・回数・段数の合計と p95 がそれぞれ前回のバージョン以下の場合に切り替えます。p95 は小さい順に並べた上で、件数の 95% を切り上げた順位の値です。時間は記録だけに使います。

部分取得には `createClient` の第 2 引数に `range` を渡します。読みたいキーに対応する範囲はプランナーが manifest から取得します。

### 文字列キーの分割

完全一致、語の辞書と転置テーブル、絞り込み列の値で分けるテーブルでは、[Iceberg の文字列の bucket 変換](https://iceberg.apache.org/spec/#bucket-transform-details)を使います。たとえば 17 分割なら manifest のテーブルに `"hash": "bucket[17]"` と記録します。数字だけのコードも文字列として扱い、先頭のゼロを保持します。

### 転置インデックスの自動配置

`contains` と `inverted` では、語辞書と転置テーブルを別々に見積もります。どちらも語をキーにしたハッシュテーブルです。クライアントはビルドが生成した manifest から分割先を取得します。

- 各テーブルの先頭最大 65,536 行を Zstd 圧縮して全体の容量を推計します。読取量の目安を B（既定 64 KiB）とすると、語辞書は平均 B / (2 × termsPerQuery)、転置テーブルは平均 B / 8 が目安です。`contains` と、termsPerQuery が 1 の場合は両方とも B / 8 を使います。辞書は入力から作った語をすべて検索するので、読むキー数は termsPerQuery を超えることがあります。
- 転置テーブルでは、キーごとの実際の行数に平均行幅を掛けた値が B / 4 を超えると、ファイル枠の範囲で行数の多い順に単独のファイルに分けます。該当するキーとファイル番号を manifest の `large` に記録します。
- 複数語はファイル単位で読み、枠が足りなければ分割数を枠内の 2 のべき乗に抑えます。B は配置の目安です。デプロイ先のファイル数・単体サイズの上限は厳守します。前回のバージョンと比較するときは全応答、合計、p95 に加え、クエリ群の先頭の読取予算も検査します。
- `select` を指定した `contains` は、1 つの語を、リストで構成する 1 行にまとめます。Parquet V2 のエンコードを使い、単独のファイルに分ける語は、行数の代わりに出現位置の数で選びます。
- 1 語の転置テーブルを単独の Zstd Parquet にしたサイズが B を超える語を大きな語として扱います。小さな語を除くため、試し書きの候補は行の JSON バイト数と列数から見積もります。この見積もりは厳密な上界ではありません。
- 大きな語のうち、文書数が `unfilteredDf` 以下のものは、絞り込みなしで読むことがあるので単独ファイルにまとめます。`unfilteredDf` を超えるものは、`filterBy` の値を `bucket[N]` で分けます。`contains` は `unfilteredDf` が 1 の場合と同じです。NULL は別区画です。取得後に列値も照合するので、ハッシュが衝突しても絞り込みの対象外の行を返しません。
- 分割数は、対象の語を個別に試し書きした平均バイト数と読取予算から求めます。最大の語がファイル上限に収まるために必要な数も考慮します。列の値の種類と、NULL 用の枠を引いた後の語あたりのファイル枠を上限に、2 のべき乗で決めます。配置後に実際のファイル数とサイズも検査します。
- 行の無い区画にはファイルを作りません。manifest の `empty` に、その区画を 1 区画 1 ビットの base64 で記録します。クライアントは、記録した区画には通信せずに 0 行を返し、それ以外のファイルが無いときはエラーにします。
- manifest の `filtered` に絞り込み列の値ごとに読む語とグループ番号、`allocation` に各テーブルが使用するファイル数を記録します。manifest 自身は含みません。

### ファイル枠を確認する

`build(config)` の返り値と `SDB audit` の `fileBudget` を見ます。

- `limit` はデプロイ先と設定を合わせた上限です。`used` は各プラグインが書いたファイルと manifest の合計です。Parquet のテーブルごとの実ファイル数は `engines.parquet.allocation`、外部範囲一覧の数は `engines.parquet.directories` に出ます。
- 残りのファイル数は、必要な数が少ないテーブルから順に割り当てます。設定に書いた順番は、分割数に影響しません。
- `constrained` は枠で分割を減らしたテーブルだけを示します。`requested` は枠がない場合の分割数、`planned` は採用した分割数です。空の区画や専用ファイルがあると実ファイル数とは異なります。
- `queries` は検査で再生した件数です。複数のテーブルを読む検索も入力 1 件につき 1 回数えます。

### 前方一致の範囲一覧

入力は 1 テーブルです。カタログでは指定したスキーマの `labels`、Parquet 入力ではファイル群をその論理名で扱います。文字列列 `label` は NULL 不可です。プランナーは圧縮後の推定容量と残りのファイル枠から分割数を決めます。キーの昇順、同じキーでは `order` 順に並べ、連続する行をファイルに分けます。同順位も区別したい場合は一意になる列を最後に指定します。

前方一致では、各ファイルの最小と最大のキーを並べた「範囲一覧」を使います。プランナーは範囲一覧を manifest の `bounds` に残す案、別ファイルに置く案、分割する案を比較します。外部化で初回の転送量が減らないときは、デプロイ先の制約に収まる限り manifest に残します。

静的アセットでは同じ配備の manifest の `directories` から先読みするテーブルを決めます。上の例では manifest を同梱し、外部範囲一覧がある場合だけ先頭ページを取得します。`{ files }` だけを渡すと、最初に manifest を取得するため 1 段増えます。

列をコードで宣言する場合や、`sdb deploy` が対応していないオブジェクトストレージを使う場合は、検査済みのビルド結果の `publish` に保存関数を渡します。失敗時は必ず例外を投げる関数を使ってください。1 データベースにつき専用のルートと単一の公開者を使います。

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

`builds/<revision>/` に全ファイルを書いた後、`current.json` にバージョンと先読み対象を記録します。`buildProject()` でビルドした場合は、`current.json` の代わりに `current/<番号>.json` に書きます。クライアントは起動時に一度だけこれを読み、同じバージョンの manifest と先頭ページを並列取得します。先読みの一覧が manifest と違えば警告し、余分な先読みは無視し、不足分は検索時に読みます。必要な範囲一覧の破損やバージョンの不一致はエラーです。既存の固定バージョンを直接読む `pin: { version }` では current.json を使いません。

各 Parquet の最小・最大は出力したキー列から求めます。範囲一覧を分けるかは、初回に減らせる転送時間と追加の 1 段にかかる時間で決めます。manifest の `engines.parquet.metadata.directories.labels.pages` に各分割の先頭ファイル番号、バイト数、分割時だけ最小・最大のキーを載せます。先頭ページ以外は接頭辞に重なる未取得分だけを並列に読みます。全ページをクライアントごとにキャッシュし、取得に失敗したページは次回再試行します。`memory` と読み込み済みの manifest を渡すと、クライアントの間でページを共有し、先頭ページも検索が使うときに初めて読みます。

前方一致の比較では、検索ごとに段数が増えないことを検査します。取得が増えた場合は、その取得が既存の段に並列に加わり、その検索の総バイト数が前より小さいときだけ許可します。同じ量や別の検索での削減では通りません。

manifest 同梱時の初回検索は、範囲一覧を内蔵していれば 1 段、外部範囲一覧なら通常 2 段です。オブジェクトストレージは current.json の解決から数えると通常 3 段です。次からはデータの取得だけで済みます。分割した範囲一覧に未取得の該当ページがあれば 1 段加わります。同じキーが境界をまたいでも順番を保ちます。空の接頭辞には空配列を返します。

外部化の比較では範囲一覧全体と、先頭ページに加えてもう 1 ページを読む案を比較します。分割案には追加ページの最大サイズと manifest の増加分も含めます。節約できるバイト数が 1,000,000 を超え、ファイル枠に収まる場合に分割します。同点なら 1 ファイルにします。デプロイ先の単体サイズ上限は優先します。広い接頭辞が複数ページにまたがる場合や同じクライアントを使い続ける場合の所要時間は、この見積もりだけでは判断できません。

1,000,000 バイトは、1 往復を 50 ms、転送を 1 秒あたり 20,000,000 バイトと仮定した値です。ほかの操作との兼ね合いで分け方を決める場合は、検索に `prefix("name", { layout: { fileList: "paged" } })` のように書きます。`"whole"` は一覧を 1 ファイルにまとめます。`"paged"` は、最初に読む量が減る場合に一覧を分割します。どちらも、ファイル枠と単体サイズ上限が優先されます。`sdb optimize` は、両方を測って比較します。

`engines.parquet.directoryCosts.labels` で manifest 内の `inlineBytes`、外部範囲一覧と参照情報の `externalBytes`、外部範囲一覧単体の `wholeBytes`、分割の見積もり `splitBytes`、上位インデックスの増分 `indexBytes`、採用理由 `chosen.reason` を確認できます。上書き時は既定の判定 `baseline` も残します。

短い入力で大量の候補がある場合、全行を取得してから上位だけを表示すると読取量が増えます。アプリで順位を前計算できる場合は、補助テーブルを `auxiliary: { ranked: lookup("key", { order: ["rank"] }) }` と宣言し、`db.ranked.get(key)` で引けます。全行を使う補助テーブルは `all("code")` で並び順を指定します。どちらも `static-db-builder/engine/parquet/internals` から import します。

### テーブルごとの圧縮

Zstd は絞り込み列を持つ転置テーブルと、絞り込み列の値で分けるテーブルでレベル 9、その他は 3 が既定です。例として、保存容量を優先する場合は、検索に次の指定を追加します。

```ts
byId: exact("id", { layout: { zstdLevel: 9 } })
```

列をコードで宣言する場合は、`tables: { labels: { layout: { zstdLevel: 9 } } }` をビルド設定に追加します。

指定できるのは整数の 1〜22 です。manifest の `zstd` に各テーブルの既定値と採用値を残します。Snappy による一部読みのテーブルへの指定はエラーになります。

### 形式の番号

| 場所 | 対象 |
|---|---|
| `manifest.json` の `format` | SDB が読む項目。今は 6 |
| `manifest.json` の `engines.<名前>.format` | 1 つのエンジンのファイルとメタデータ |
| `current/<番号>.json` の `format` | 使用中のバージョンを示すファイル |
| `versions/<番号>/<revision>.json` の `format` | アップロードしたバージョンの記録 |

- クライアントは、これらの番号が自分の知っているものと一致するインデックスだけを開きます。番号が変わるバージョンに SDB を更新したら、インデックスを作り直してアプリと一緒にデプロイしてください。
- クライアントは、知らない項目を無視します。そのため、SDB は番号を変えずに項目を追加できます。
- `current/<番号>.json` の番号は、形式の番号からも計算します。形式の番号が変わる更新の後は、`sdb build` で生成コードを書き直すまで、`sdb deploy` は止まります。その後の `sdb deploy` は別のファイルに書き、公開中のアプリはそれまでのバージョンを読み続けます。
- `sdb versions prune` は、`current/` のどれかのファイルが示しているバージョンを削除しません。SDB のどのバージョンが書いたファイルでも同じです。`sdb versions deploy` は、前の形式のバージョンには切り替えません。アップロードしたときのバージョンの SDB を使ってください。
- 複数のプロジェクトがバケットの同じフォルダにデプロイする場合は、すべてのプロジェクトの SDB を同時に更新してください。新しい SDB が書いた `current/` のファイルを前の SDB が読めないと、前の SDB の `sdb deploy` と `sdb versions` のコマンドはエラーで終了します。公開中のアプリには影響しません。

### ファイルの配置

```text
manifest.json
<ビルド>/<エンジン>/<テーブル>/<検索>/...
```

- `<ビルド>` は、manifest の `revision` の先頭 16 文字です。`sdb deploy` では `builds/<revision>/` になり、manifest もその中に置きます。
- Parquet のエンジンのファイル名は、`0.parquet`、`1.parquet` のような番号です。`all()` と `query()` は、`<表>/<検索>.parquet` という 1 つのファイルを書きます。
- 別ファイルに置く範囲一覧のページは、前方一致の検索のフォルダの `list.0.json`、`list.1.json` のようなファイルです。
- `contains` と `inverted` は、検索のフォルダの下に `terms`、`rare`、`hot` のフォルダを作ります。`tokenize: "trigram"` の場合や、`normalize` が空でない場合は、その設定の名前のフォルダを間に挟みます。`select` を指定した `contains` が作るのは `rare` だけで、`places` で始まる名前のフォルダに入ります。
- テーブルの名前どうしと、1 つのテーブルの検索の名前どうしは、大文字と小文字の違い以外で区別できる必要があります。大文字と小文字を区別しないファイルシステムがあるためです。
