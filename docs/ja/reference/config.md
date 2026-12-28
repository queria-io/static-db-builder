---
description: sdb.config.ts に書く項目の一覧、列名の補完、列の型、出力先。
sidebar:
  order: 1
---

# 設定

`sdb.config.ts` の default export に書く項目です。`source` と `indexes` 以外は省略できます。表にない項目を書くと、`sdb build` がエラーで知らせます。`source`、`host`、検索の関数に渡す項目も同じです。

| 項目 | 内容 | 既定 |
|---|---|---|
| `source` | 元データ。[元データ](#元データ)を参照 | なし。`plugins` が決める場合は省略できる |
| `indexes` | テーブルの名前ごとの検索。[検索の関数](search.md)を参照 | なし。`plugins` が決める場合は省略できる |
| `queries` | 複数のテーブルにまたがる検索。`sql()` など | なし |
| `select` | テーブルごとに公開する列 | すべての列 |
| `host` | インデックスを置く場所。[デプロイ先](hosts.md)を参照 | `local("./public/sdb")` |
| `output` | アプリ用に生成する TypeScript のファイル | `./src/sdb.generated.ts` |
| `manifest` | インデックスを説明するファイルの名前 | `"manifest.json"` |
| `limits` | `maxReadBytes`: 1 回の検索で読んでよい最大のバイト数。文書や図形を持つ行のように、1 行が大きいテーブルでは大きくする。`buildMemoryBytes`: ビルドで DuckDB が使えるメモリの上限。大きいテーブルのビルドがメモリ不足で止まるときに大きくする | `{ maxReadBytes: 65536, buildMemoryBytes: 2147483648 }` |
| `check` | 切り替える前に実行する検査。[検索結果を確認する](../guide/check.md)を参照。`false` は省略と同じ | なし |
| `plugins` | 設定を決めるプラグイン。[`dataFolder()`](../guide/tables.md#フォルダに置いたファイルをすべて検索する) など。自分で作る場合は[設定を決めるプラグイン](plugins.md#設定を決めるプラグイン)を参照 | なし |

## 元データ

| 書き方 | 読み込み元 | 読むもの |
|---|---|---|
| `csv("./items.csv")` | `static-db-builder/source/csv` | CSV。`csv({ items: "./items.csv", shops: "./shops.csv" })` で複数のテーブル |
| `parquet("./items.parquet")` | `static-db-builder/source/parquet` | Parquet |
| `folder("./data")` | `static-db-builder/source/folder` | フォルダの直下の CSV と Parquet。ファイル名をテーブルの名前にするので、半角の英数字と `_` だけを使う |
| `fdl(url)` | `static-db-builder/source/fdl` | FDL のデータセットのテーブル。`npm install -D @queria-io/fdl` が必要 |
| `views(source, { … })` | `static-db-builder/source/views` | ほかのデータソースのテーブルから SQL で作ったテーブル。[SQL でテーブルを作る](../guide/tables.md#sql-でテーブルを作る) を参照 |

2 つ目の引数で、次の項目を指定できます。

| 項目 | 関数 | 内容 |
|---|---|---|
| `types` | `csv()` | 列の DuckDB の型。`{ types: { code: "INTEGER" } }` のように書く。`csv({ items: … })` のようにテーブルに名前を付けたときは、`{ types: { items: { code: "INTEGER" } } }` のようにテーブルごとに書く。[列の型](#列の型)を参照 |
| `snapshotDir` | `csv()`、`parquet()`、`folder()` | ビルドで読む、元データのコピーを置くフォルダ。既定は `.sdb/sources`。インデックスのフォルダの外にする |
| `version` | `fdl()` | 読むバージョン。番号（`2.0.1`）、互換の範囲（`^2`）、commit の ID のどれか。既定は最新のバージョン |
| `schema` | `fdl()` | テーブルがあるスキーマ。既定は `main` |

- `csv()` と `parquet()` には、`csv(["a.csv", "b.csv"])` のように、1 つのテーブルのファイルを複数渡せます。列と列の順番は、すべてのファイルで同じにします。パスは 1 つずつ書きます。`*.csv` のような指定はできません。
- CSV は、1 行目に列名を書き、値をカンマで区切ります。列の数と改行コードは、すべての行で同じにします。違う行があると、ビルドは止まります。`#` で始まる行もデータとして読みます。値を囲む引用符は `"` だけで、`'` は値の一部として読みます。
- `snapshotDir` のコピーには、公開しないものも含めて、元データのすべての行と列が入ります。Git とデプロイの対象に含めないでください。以前のコピーは自動では削除されません。
- 別の形式を読む場合は、[元データを読むプラグイン](plugins.md#元データを読むプラグイン)を書きます。

### FDL のテーブルを読む

[FDL](https://fdl.queria.io) で公開したデータセットの URL を `fdl()` に渡します。先に `npm install -D @queria-io/fdl` を実行してください。

```ts
source: fdl(url, { schema: "sales" }),
```

- `indexes` には、データセットにあるテーブルの名前を書きます。
- テーブルが `main` 以外のスキーマにあるときは、`schema` を書きます。
- 読めるのは、FDL 2 で公開したデータセットです。FDL 0.x（PyPI の `fdl-cli`）で公開したデータセットは読めません。

## 設定ファイルで列名を補完する

最初のビルドが終わったら、設定を `defineConfig<Rows>()` で囲みます。エディタがテーブルと列の名前を補完し、存在しない列名をエラーにします。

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

- 補完に出る列は、最後にビルドしたときのものです。元データの列を変えたら、`npx sdb build --update` で型を作り直します。型が古いままその列を書くと、エラーの中に `RunSdbBuild` と表示されます
- 生成ファイルがまだないときは、`import type` の行がエラーになります。`sdb build` はそのまま実行でき、終わるとエラーは消えます
- `order` には DuckDB の式を書けるので、列名の検査はビルド時に行います
- `defineConfig` で囲まなくても、ビルドの結果は同じです

## 列の型

型は元データから決めます。Parquet とカタログは、元の型を使います。CSV は、すべての値が元の文字に戻せる列だけを数値、真偽値、日付にします。空の値は `null` になり、型の判定には影響しません。`000042`、`1.10`、32 ビットに収まらない整数を含む列は文字列のままにし、理由を表示します。型を指定する場合は DuckDB の型名を書きます。

```ts
source: csv("./items.csv", { types: { code: "INTEGER" } })
// テーブルに名前を付けたとき
source: csv({ items: "./items.csv", shops: "./shops.csv" }, { types: { items: { code: "INTEGER" } } })
```

2 回目からは、`sdb.generated.ts` に書いた型のまま読めるかを確認します。型は `// sdb:` で始まるコメントから読みます。フォーマッターで書き換えても構いませんが、この行は残してください。次の場合はビルドを止め、前回のインデックスを残します。

- 前回の型では読めない値がある
- 空欄がなかった列に空欄がある
- 列が増えた、または無くなった
- SDB の更新で、[日本語の検索](../guide/articles.md#日本語の表記の違いに対応する)などの規則のバージョンが変わった

変更を受け入れる場合は `npx sdb build --update` を実行します。生成されるコードが変わるので、アプリもデプロイします。

日によって空欄が入る列は、その行の扱いを決めておくと、定期的な更新が止まりません。[`views()`](../guide/tables.md#sql-でテーブルを作る) で行を除くか、`coalesce(price, '0')::integer as price` のように空欄を別の値に置き換えます。

```ts
source: views(csv("./items.csv"), {
  items: "select * replace (price::integer as price) from items where price is not null",
})
```

インデックスには、元データのすべての列が入ります。公開しない列がある場合は、公開する列を `select` に書きます。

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

`host` には、インデックスを置く場所を書きます。`local()` は `static-db-builder/host/local` から読み込みます。

- `local()` には、サイトとして公開するフォルダの中に、インデックス専用のフォルダを指定します。ビルドのたびにフォルダごと置き換えるので、ほかのファイルがあるとエラーで止まります。
- アプリは、サイトの直下からインデックスを読みます。GitHub Pages のように `/<リポジトリ名>/` で公開する場合は、`from: "/<リポジトリ名>/"` にします。
- ほかのデプロイ先は[デプロイ先](hosts.md)にあります。

`output` に SDB が作ったものではないファイルがある場合は、上書きせずに止まります。クラウドのストレージに置く場合は、[デプロイして切り替える](../guide/deploy.md)を参照してください。
