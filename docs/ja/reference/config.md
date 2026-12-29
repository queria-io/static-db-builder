---
description: sdb.config.ts に書く項目の一覧、列名の補完、列の型、出力先。
sidebar:
  order: 1
---

# 設定

`sdb.config.ts` の `export default` に書く項目です。`source` と `indexes` は必ず書きます。ほかは省略できます。存在しない項目を書くと、`sdb build` がエラーで止まります。

| 項目 | 内容 | 既定 |
|---|---|---|
| `source` | 元データ。[元データ](#元データ)を参照 | 必須。`plugins` が決める場合は省略できる |
| `indexes` | テーブルの名前ごとの検索。[検索関数](search.md)を参照 | 必須。`plugins` が決める場合は省略できる |
| `queries` | 複数のテーブルを使う検索。`sql()` など | なし |
| `select` | インデックスに入れる列。テーブルごとに書く | すべての列 |
| `host` | インデックスを置く場所。[デプロイ先](hosts.md)を参照 | `local("./public/sdb")` |
| `output` | アプリが import する、`sdb build` が作る TypeScript のファイル | `./src/sdb.generated.ts` |
| `manifest` | アプリが最初に読む、インデックスの一覧のファイルの名前 | `"manifest.json"` |
| `limits` | `maxReadBytes`: 1 回の検索で読むバイト数の上限。文書や図形が入っていて、1 行が大きいテーブルでは増やす。`buildMemoryBytes`: ビルドで DuckDB が使うメモリの上限。メモリ不足でビルドが止まるときに増やす | `{ maxReadBytes: 65536, buildMemoryBytes: 2147483648 }` |
| `check` | 新しいインデックスに置き換える前に実行する検査。[検索結果のテスト](../guides/check.md)を参照。`false` は省略と同じ | なし |
| `plugins` | ほかの項目を自動で決めるプラグイン。[`dataFolder()`](../guides/tables.md#フォルダに置いたファイルをすべて検索する) など。自分で作る場合は[設定を決めるプラグイン](plugins.md#設定を決めるプラグイン)を参照 | なし |

## 元データ

| 書き方 | import するパス | 読むもの |
|---|---|---|
| `csv("./items.csv")` | `static-db-builder/source/csv` | CSV。`csv({ items: "./items.csv", shops: "./shops.csv" })` で複数のテーブル |
| `parquet("./items.parquet")` | `static-db-builder/source/parquet` | Parquet |
| `folder("./data")` | `static-db-builder/source/folder` | フォルダの直下の CSV と Parquet。ファイル名をテーブルの名前にするので、半角の英数字と `_` だけを使う |
| `fdl(url)` | `static-db-builder/source/fdl` | FDL のデータセットのテーブル。`npm install -D @queria-io/fdl` が必要 |
| `views(source, { … })` | `static-db-builder/source/views` | ほかの元データから SQL で作ったテーブル。[SQL でテーブルを作る](../guides/tables.md#sql-でテーブルを作る)を参照 |

2 つ目の引数で、次の項目を指定できます。

| 項目 | 関数 | 内容 |
|---|---|---|
| `types` | `csv()` | 列の DuckDB の型。`{ types: { code: "INTEGER" } }` のように書く。`csv({ items: … })` のようにテーブルに名前を付けたときは、`{ types: { items: { code: "INTEGER" } } }` のようにテーブルごとに書く。[列の型](#列の型)を参照 |
| `snapshotDir` | `csv()`、`parquet()`、`folder()` | 元データのコピーを置くフォルダ。ビルドはこのコピーを読む。インデックスのフォルダの外にする。既定は `.sdb/sources` |
| `version` | `fdl()` | 読むバージョン。番号（`2.0.1`）、互換の範囲（`^2`）、commit の ID のどれか。既定は最新のバージョン |
| `schema` | `fdl()` | テーブルがあるスキーマ。既定は `main` |

- `csv()` と `parquet()` には、`csv(["a.csv", "b.csv"])` のように、1 つのテーブルのファイルを複数渡せます。列と列の順番は、すべてのファイルで同じにします。パスは 1 つずつ書きます。`*.csv` のような指定はできません。
- CSV は、1 行目に列名を書き、値をカンマで区切ります。列の数と改行コードは、すべての行で同じにします。違う行があると、ビルドが止まります。
- CSV の値を囲む引用符は `"` です。`'` は値の一部として読みます。`#` で始まる行も、コメントではなくデータとして読みます。
- `snapshotDir` のコピーには、公開しない列も含めて、元データがすべて入ります。Git に入れたり、デプロイしたりしないでください。以前のコピーは自動では消えません。
- ほかの形式を読むには、[元データを読むプラグイン](plugins.md#元データを読むプラグイン)を作ります。

### FDL のテーブルを読む

[FDL](https://fdl.queria.io) で公開したデータセットの URL を `fdl()` に渡します。先に `npm install -D @queria-io/fdl` を実行してください（0.35 以降が必要です）。

```ts
source: fdl(url, { schema: "sales" }),
```

- `indexes` には、データセットにあるテーブルの名前を書きます。
- テーブルが `main` 以外のスキーマにあるときは、`schema` を書きます。
- 読めるのは、FDL 2 で公開したデータセットです。FDL 0.x（PyPI の `fdl-cli`）で公開したデータセットは読めません。

## 設定ファイルで列名を補完する

設定を `defineConfig<Rows>()` で囲むと、エディタがテーブルと列の名前を補完し、存在しない列名をエラーで知らせます。`Rows` は `sdb build` が作る型なので、一度ビルドしてから書いてください。

```ts
// sdb.config.ts
import { defineConfig } from "static-db-builder/config"
import { csv } from "static-db-builder/source/csv"
import { exact, prefix } from "static-db-builder/engine/parquet"
import type { Rows } from "./src/sdb.generated.ts" // sdb build が作るファイル

export default defineConfig<Rows>({
  source: csv("./items.csv"),
  indexes: { items: { byId: exact("id"), suggest: prefix("title") } },
})
```

- 元データの列を変えたら、`npx sdb build --update` で型を作り直します。作り直す前に新しい列を書くと、エラーの中に `RunSdbBuild` と表示されます。
- `sdb.generated.ts` がまだないときは、`import type` の行がエラーになります。そのまま `npx sdb build` を実行すると、エラーは消えます。
- `order` に書いた列名は、エディタでは確認できません。ビルドのときに確認します。
- `defineConfig` で囲まなくても、同じインデックスができます。

## 列の型

SDB は、元データから列の型を決めます。

- Parquet と FDL では、元データの型をそのまま使います。
- CSV では、すべての値が数値の列は数値に、日付の列は日付に、真偽値の列は真偽値にします。`000042` や `1.10` のように、数値にすると元の書き方に戻せない値や、32 ビットに収まらない整数があると、列全体を文字列にして、理由を表示します。
- CSV の空欄は `null` になります。

型を自分で決めるときは、DuckDB の型の名前を書きます。

```ts
source: csv("./items.csv", { types: { code: "INTEGER" } })
// テーブルに名前を付けたとき
source: csv({ items: "./items.csv", shops: "./shops.csv" }, { types: { items: { code: "INTEGER" } } })
```

### 型が変わったとき

2 回目からのビルドでは、データが前回と同じ型で読めるかを確認します。次のどれかに当たると、ビルドが止まり、前回のインデックスが残ります。

- 前回の型では読めない値がある
- 空欄がなかった列に、空欄がある
- 列が増えた、または減った
- SDB の更新で、[日本語の検索](../guides/articles.md#日本語の表記の違いに対応する)などの規則のバージョンが変わった

変わってよいときは、`npx sdb build --update` を実行します。`sdb.generated.ts` も変わるので、アプリもデプロイしてください。

前回の型は、`sdb.generated.ts` の `// sdb:` で始まるコメントに入っています。フォーマッターを使ってもかまいませんが、この行は消さないでください。

### 空欄が入る日と入らない日がある列

このような列があると、定期的な更新が途中で止まることがあります。[`views()`](../guides/tables.md#sql-でテーブルを作る) で空欄の行を除くか、`coalesce(price, '0')::integer as price` のように空欄をほかの値に置き換えてください。次の例は、空欄の行を除きます。

```ts
source: views(csv("./items.csv"), {
  items: "select * replace (price::integer as price) from items where price is not null",
})
```

### 公開する列を選ぶ

何も書かないと、元データのすべての列がインデックスに入り、サイトを見る人が読めます。公開しない列があるときは、公開する列だけを `select` に書きます。

```ts
select: { items: ["id", "title", "category"] }
```

## 出力先

```ts
export default {
  source, indexes,
  host: local("./apps/web/public/sdb"),      // 既定は local("./public/sdb")
  output: "./apps/web/src/sdb.generated.ts", // 既定は ./src/sdb.generated.ts
}
```

`host` はインデックスを置く場所、`output` はアプリが import するファイルの場所です。`local()` は `static-db-builder/host/local` から import します。

- `local()` には、サイトとして公開するフォルダの中の、インデックスだけを入れるフォルダを書きます。ビルドのたびにフォルダの中身をすべて置き換えるので、ほかのファイルがあるとエラーで止まります。
- `output` の場所に、SDB が作ったものではないファイルがあるときも、上書きせずに止まります。
- サイトを `/<リポジトリ名>/` のようなサブフォルダで公開するときは、アプリの `createClient` に [`from`](client.md#http-で読む) を渡します。
- ほかの場所に置く方法は、[デプロイ先](hosts.md)と[デプロイとロールバック](../guides/deploy.md)にあります。
