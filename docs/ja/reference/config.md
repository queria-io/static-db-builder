---
description: sdb.config.ts に書く設定の一覧、列名の補完、列の型、出力先。
sidebar:
  order: 1
---

# 設定

`sdb.config.ts` の `export default` に記述するトップレベル設定の一覧です。`source` と `indexes` は必須（プラグインが設定する場合を除く）、そのほかは省略できます。存在しない設定を書くと `sdb build` はエラーで終了します。

| 設定 | 説明 | 既定値 |
|---|---|---|
| `source` | 元データ。[元データ](#元データ)を参照 | 必須（プラグインが設定する場合は省略可） |
| `indexes` | テーブルごとの検索関数。[検索関数](search.md)を参照 | 必須（プラグインが設定する場合は省略可） |
| `queries` | 複数のテーブルを使う検索（`sql()` など） | なし |
| `select` | インデックスに含める列をテーブルごとに指定。[公開する列を選ぶ](#公開する列を選ぶ)を参照 | すべての列 |
| `host` | インデックスのデプロイ先。[デプロイ先](hosts.md)を参照 | `local("./public/sdb")` |
| `output` | `sdb build` が生成し、アプリが import する TypeScript ファイル | `./src/sdb.generated.ts` |
| `manifest` | クライアントが最初に読むインデックス一覧のファイル名 | `"manifest.json"` |
| `limits` | ビルドと読み取りの上限（`maxReadBytes`、`buildMemoryBytes`）。[上限](#上限)を参照 | `64 KiB` / `2 GiB` |
| `check` | 新しいインデックスに置き換える前に実行する検査。[検索結果のテスト](../guides/check.md)を参照。`false` で無効化 | なし |
| `plugins` | ほかの設定を自動で補うプラグイン（[`dataFolder()`](../guides/sources.md#フォルダに置いたファイルをすべて検索する) など）。[設定を決めるプラグイン](plugins.md#設定を決めるプラグイン)を参照 | なし |

### 上限

| 設定 | 説明 | 既定値 |
|---|---|---|
| `maxReadBytes` | 1 回の検索で読み取るバイト数の上限。文書や図形など 1 行が大きいテーブルでは増やす | `65_536`（64 KiB） |
| `buildMemoryBytes` | ビルド中に DuckDB が使用できるメモリの上限。メモリ不足でビルドが失敗する場合に増やす | `2_147_483_648`（2 GiB） |

## 元データ

| 書き方 | import パス | 説明 |
|---|---|---|
| `csv("./items.csv")` | `static-db-builder/source/csv` | CSV を読む。複数テーブルは `csv({ items: "./items.csv", shops: "./shops.csv" })` |
| `parquet("./items.parquet")` | `static-db-builder/source/parquet` | Parquet を読む |
| `folder("./data")` | `static-db-builder/source/folder` | フォルダ直下の CSV と Parquet を読む。ファイル名がテーブル名になるため半角英数字と `_` のみ使う |
| `fdl(url)` | `static-db-builder/source/fdl` | FDL データセットのテーブルを読む。[FDL のテーブルを読む](#fdl-のテーブルを読む)を参照 |
| `views(source, { … })` | `static-db-builder/source/views` | ほかの元データから SQL でテーブルを作る。[SQL でテーブルを作る](../guides/sources.md#sql-でテーブルを作る)を参照 |

第 2 引数で以下のオプションを指定できます。

| オプション | 対象関数 | 説明 |
|---|---|---|
| `types` | `csv()` | 列の DuckDB 型（例: `{ types: { code: "INTEGER" } }`）。テーブル名付き（`csv({ items: … })`）では `{ types: { items: { code: "INTEGER" } } }` のようにテーブルごとに指定。[列の型](#列の型)を参照 |
| `snapshotDir` | `csv()`、`parquet()`、`folder()` | 元データのコピーを置くディレクトリ。ビルドはこのコピーを読む。インデックスの出力先とは別の場所にする。既定値: `.sdb/sources` |
| `version` | `fdl()` | 読むバージョン。バージョン番号（`2.0.1`）、互換範囲（`^2`）、コミット ID のいずれか。既定値: 最新バージョン |
| `schema` | `fdl()` | テーブルがあるスキーマ。既定値: `main` |

- `csv()` と `parquet()` には `csv(["a.csv", "b.csv"])` のように 1 つのテーブルとして読むファイル配列を渡せます。すべてのファイルで列構成と順序を揃える必要があります。`*.csv` のようなグロブパターンは使えません。
- CSV は 1 行目を列名、値をカンマ区切りとし、すべての行で列数と改行コードを統一します。揃っていない行があるとビルドが失敗します。
- CSV の引用符は `"` です。`'` は値の一部として扱い、`#` で始まる行もコメントではなくデータとして読み込みます。
- `snapshotDir` のコピーには `select` で除外した列も含めすべての元データが入ります。Git に含めたりデプロイしたりしないでください。古いコピーは自動削除されません。
- ほかの形式を読むには[元データを読むプラグイン](plugins.md#元データを読むプラグイン)を作成します。

### FDL のテーブルを読む

あらかじめ `@queria-io/fdl` 0.42 をインストールし、[FDL](https://fdl.queria.io) で公開したデータセットの URL を `fdl()` に渡します。

```sh
npm install -D @queria-io/fdl@0.42
```

```ts
source: fdl(url, { schema: "sales" }),
```

- `indexes` にはデータセット内のテーブル名をそのまま指定します。
- `version` でバージョンを指定できます。省略時は利用可能な最新のバージョンを選びます。ビルド中は同じコミットの Iceberg REST カタログを使います。
- `datapackage.json` に記載された旧形式の `commits/<id>.json` と現行の `datapackage-<id>.json` に対応します。`version` にコミット ID を指定するときも、`datapackage.json` が必要です。`fdl.json` しかないデータセットは読めません。

## 設定ファイルで列名を補完する

設定を `defineConfig<Rows>()` で囲むと、エディタがテーブル名と列名を補完し、存在しない列名を型エラーとして検出します。`Rows` は `sdb build` が生成する型のため、一度ビルドしてから記述してください。

```ts
// sdb.config.ts
import { defineConfig } from "static-db-builder/config"
import { csv } from "static-db-builder/source/csv"
import { exact, prefix } from "static-db-builder/engine/parquet"
import type { Rows } from "./src/sdb.generated.ts" // sdb build が生成するファイル

export default defineConfig<Rows>({
  source: csv("./items.csv"),
  indexes: { items: { byId: exact("id"), suggest: prefix("title") } },
})
```

- 元データの列を変更したら `npx sdb build --update` で型を再生成します。再生成前に新しい列を書くと、`RunSdbBuild` を含む型エラーが表示されます。
- `sdb.generated.ts` がまだ存在しない間は `import type` 行がエラーになりますが、そのまま `npx sdb build` を実行すると解消します。
- `order` に指定した列名はエディタでは検証されず、ビルド時に検査されます。

## 列の型

SDB は元データから各列の型を決定します。

- **Parquet・FDL**: 元データの型をそのまま使います。
- **CSV**: すべての値が数値なら数値型、日付なら日付型、真偽値なら真偽値型にします。`000042` や `1.10` のように数値化すると元の表記を復元できない値や 32 ビットに収まらない整数が含まれる場合は、列全体を文字列型にして理由を表示します。
- CSV の空セルは `null` になります。

型を明示する場合は DuckDB の型名を指定します。

```ts
source: csv("./items.csv", { types: { code: "INTEGER" } })
// テーブル名を付けた場合
source: csv({ items: "./items.csv", shops: "./shops.csv" }, { types: { items: { code: "INTEGER" } } })
```

### 型が変わったとき

2 回目以降のビルドでは、データが前回と同じ型で読めるかを検証します。次のいずれかに該当するとビルドが失敗し、前回のインデックスが残ります。

- 前回の型で解釈できない値がある
- 前回まで `null` がなかった列に `null` が含まれている
- 列が追加または削除された
- SDB の更新で[日本語の検索](../guides/articles.md#日本語の表記の違いに対応する)などの規則バージョンが変わった

変更を反映する場合は `npx sdb build --update` を実行します。`sdb.generated.ts` も更新されるためアプリも併せてデプロイしてください。

前回の型情報は `sdb.generated.ts` 内の `// sdb:` で始まるコメントに記録されています。フォーマッターをかけても問題ありませんが、この行は削除しないでください。

### null が含まれる日と含まれない日がある列

日によって `null` の有無が変わる列があると定期ビルドが失敗することがあります。[`views()`](../guides/sources.md#sql-でテーブルを作る) で `null` の行を除外するか、`coalesce(price, '0')::integer as price` のように別の値で埋めてください。以下は `price` が `null` の行を除外する例です。

```ts
source: views(csv("./items.csv"), {
  items: "select * replace (price::integer as price) from items where price is not null",
})
```

## 公開する列を選ぶ

既定では元データのすべての列がインデックスに含まれ、サイト訪問者から読める状態になります。非公開の列がある場合は、公開する列だけを `select` に指定します。

```ts
select: { items: ["id", "title", "category"] }
```

## 出力先

```ts
export default {
  source, indexes,
  host: local("./apps/web/public/sdb"),      // 既定値: local("./public/sdb")
  output: "./apps/web/src/sdb.generated.ts", // 既定値: ./src/sdb.generated.ts
}
```

`host` はインデックスの出力先、`output` はアプリが import する生成ファイルのパスです。`local()` は `static-db-builder/host/local` から import します。

- `local()` にはサイト公開ディレクトリ内のインデックス専用フォルダを指定します。ビルドのたびにフォルダ全体を入れ替えるため、無関係なファイルがあるとエラーで終了します。
- `output` に SDB が生成したものではないファイルがある場合も上書きせず終了します。
- サイトを `/<リポジトリ名>/` のようなサブパスで公開する場合は、アプリの `createClient` に [`from`](client.md#http-で読む) を渡します。
- そのほかのデプロイ先は[デプロイ先](hosts.md)と[デプロイとロールバック](../guides/deploy.md)を参照してください。
