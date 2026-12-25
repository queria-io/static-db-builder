---
title: SDB
description: 表のデータから検索用のファイルを作り、そのファイルを読む検索の関数をアプリ用に生成するライブラリ。
sidebar:
  label: はじめに
  order: 1
---

SDB（Static Database Builder）は、CSV、Parquet、FDL の表から検索用のファイル（索引）を作り、そのファイルを読む検索の関数をアプリ用に生成するライブラリです。索引は静的なファイルなので、データベースのサーバーを動かさずに、静的サイトやクラウドのストレージに置いて検索できます。

## SDB がすること

- 元データを読み、列の型を決めます。
- 検索ごとに、1 回の検索で読む量が少なくなるようにファイルを分けて書きます。
- 書いたファイルが、置き場所のファイル数と大きさの上限に収まるかを確かめます。
- 設定に書いた検索を新しい索引で実行し、期待と違えば前の索引を残します。
- アプリから呼ぶ検索の関数と、列の型を TypeScript で生成します。
- クラウドのストレージに索引を置き、新しいバージョンに切り替えます。前のバージョンにも戻せます。

## どんなときに使うか

SDB は、商品の一覧、住所の表、法人の台帳、記事のように、運営側が更新するデータをアプリから検索するときに使います。データが変わったら索引を作り直し、利用者は読むだけです。

| したいこと | 使うもの |
|---|---|
| ときどき作り直すデータを、サイトや API から検索する | SDB |
| 利用者が行を追加・変更する。変更を数秒以内に見せる | データベースのサーバー |
| 利用者ごとに見せる行を変える | データベースのサーバーか、索引の手前に置く自分の API。索引をダウンロードできる人は、中身をすべて読めます |
| 大きい表を SQL で分析する。データセットをほかの人に配る | Parquet や Iceberg の表を DuckDB などで読む。[FDL](https://www.npmjs.com/package/@queria-io/fdl) は表をバージョンと説明付きで公開する道具で、SDB はその表から索引を作れます |

## 試す

商品が 3 件の CSV から索引を作り、検索するまでの手順です。TypeScript のファイルをそのまま実行できる Node.js 22.18 以降を使います。

### 1. インストールする

```sh
mkdir my-search && cd my-search
npm init -y
npm pkg set type=module
npm install static-db-builder
```

ビルドに使う DuckDB も一緒に入ります。アプリが読み込む `static-db-builder/client` は DuckDB を読み込まないので、アプリのバンドルに DuckDB は入りません。

### 2. データを用意する

次の内容を `items.csv` に保存します。

```csv
id,title,category
001,防水ボトル,台所
002,小型スピーカー,音響
003,卓上スピーカー,音響
```

### 3. 設定を書く

`sdb.config.ts` に、元データの場所と、どの列をどう検索するかを書きます。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact, prefix } from "static-db-builder/engine/parquet"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      suggest: prefix("title"),
      search: contains("title", { filterBy: "category" }),
    },
  },
}
```

`items` は表の名前で、ファイル名から決まります。`byId`、`suggest`、`search` は検索に付ける名前で、自由に決められます。

### 4. ビルドする

```sh
npx sdb build
```

列ごとに決めた型が表示されます。`id` は、数値にすると `001` が `1` に変わるので、文字列のままです。次の 2 つができます。

- `public/sdb/`: 検索用の索引。サイトと一緒に配信します。Git には入れません
- `src/sdb.generated.ts`: 列の型と検索の一覧。アプリから読み込みます。Git に入れます

### 5. 検索する

次の内容を `try.ts` に保存します。手元のディスクから索引を読みます。

```ts
// try.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

const files = async (path: string) => new Uint8Array(await readFile(`public/${path}`)).buffer
const db = await createClient(search, { files })

console.log(await db.items.byId("001"))
console.log(await db.items.suggest("防水"))
console.log(await db.items.search("スピーカー", { where: { category: "音響" } }))
```

```sh
node try.ts
```

どの検索も行の配列を返し、該当する行が無ければ空の配列を返します。初めの 2 つは防水ボトルを、最後は 2 つのスピーカーを返します。値が重複しない列なら、先頭の行を取り出します: `const [item] = await db.items.byId("001")`

## サイトから検索する

ブラウザでは、`httpFiles` で索引を HTTP から読みます。次のコードは、Vite や Next.js のように `public/` の中身がサイトの直下で配信される場合に動きます。

```ts
import { createClient, httpFiles } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search, { files: httpFiles("/") })

const items: Rows["items"][] = await db.items.search("スピーカー")
```

別のフォルダ、クラウドのストレージ、Cloudflare Workers から読む方法は、[アプリから読む](reference/client.md)にあります。

## 次に読むもの

- [エンジンを選ぶ](guide/engines.md): データに合う検索とファイル形式の選び方
- [表を検索する](guide/tables.md): 絞り込み、自由な条件、SQL
- [検索結果を確かめる](guide/check.md): ビルドのたびに期待する結果を確かめる
- [デプロイして切り替える](guide/deploy.md): クラウドのストレージやサーバーに置く
- [設計](design.md): 用語、扱う範囲、本体とプラグインの分担

## staticdatabase.org との関係

[staticdatabase.org](https://staticdatabase.org) は、静的データベース全般と、その[パターン](https://staticdatabase.org/ja/patterns/)を解説するサイトです。運営者は SDB の開発者と同じです。SDB は静的データベースを作る道具の一つで、標準仕様や公式の実装ではありません。
