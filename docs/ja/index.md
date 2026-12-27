---
title: SDB – Static Database Builder
description: テーブルのデータから検索用のファイルを作り、そのファイルを読む検索の関数をアプリ用に生成するライブラリ。
sidebar:
  label: 概要
  order: 1
---

SDB（Static Database Builder）は、CSV、Parquet、FDL のテーブルから検索用のファイル（インデックス）を作り、そのファイルを読む検索の関数をアプリ用に生成するライブラリです。インデックスは静的なファイルなので、データベースのサーバーを動かさずに、静的サイトやクラウドのストレージに置いて検索できます。

<picture>
  <source media="(max-width: 600px)" srcset="https://sdb.staticdatabase.org/overview-ja-narrow.svg">
  <img src="https://sdb.staticdatabase.org/overview-ja.svg" alt="SDB は元データと sdb.config.ts を読み、静的ファイルのインデックスと型付きの検索関数を作る。アプリは検索関数を呼び出し、HTTP でインデックスを読む" width="644" height="290" style="width: 100%; height: auto">
</picture>

## 試す

[MoMA の所蔵作品のデータ](https://github.com/MuseumofModernArt/collection)（CC0）、16 万件を題名で検索できます。インデックスはこのページと同じサイトから静的なファイルとして配信しているので、データベースのサーバーなしで動きます。検索ごとに読んだファイルの数とサイズを、検索欄の下に表示します。

<iframe src="/demo/?lang=ja" title="作品を検索する" loading="lazy" style="width: 100%; height: 480px; border: 0"></iframe>

[デモだけを開く](https://sdb.staticdatabase.org/demo/?lang=ja)こともできます。[デモのソースコード](https://github.com/queria-io/static-db-builder/tree/main/site/demo)も公開しています。

## SDB がすること

- 元データを読み、列の型を決めます。
- 検索ごとに、1 回の検索で読む量が少なくなるようにファイルを分けて書きます。
- 書いたファイルが、デプロイ先のファイル数とサイズの上限に収まるかを確認します。
- 設定に書いた検索を新しいインデックスで実行し、期待と違えば前のインデックスを残します。
- アプリから呼ぶ検索の関数と、列の型を TypeScript で生成します。
- クラウドのストレージにインデックスを置き、新しいバージョンに切り替えます。前のバージョンにも戻せます。

## どんなときに使うか

SDB は、商品の一覧、住所のテーブル、法人の台帳、記事のように、運営側が更新するデータをアプリから検索するときに使います。データが変わったら、運営側がインデックスを作り直します。利用者がデータを変更することはできません。

| したいこと | 使うもの |
|---|---|
| ときどき作り直すデータを、サイトや API から検索する | SDB |
| 利用者が行を追加・変更する。変更を数秒以内に見せる | データベースのサーバー |
| 利用者ごとに見せる行を変える | データベースのサーバーか、インデックスの手前に置く自分の API。インデックスをダウンロードできる人は、内容をすべて読めます |
| 大きいテーブルを SQL で分析する。データセットをほかの人に配る | Parquet や Iceberg のテーブルを DuckDB などで読む。[FDL](https://fdl.queria.io) はテーブルをバージョンと説明付きで公開するツールで、SDB はそのテーブルからインデックスを作れます |

## 例

データの場所と検索を設定に書きます。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      search: contains("title", { filterBy: "category" }),
    },
  },
}
```

`npx sdb build` を実行すると、設定に書いた名前の検索をアプリから呼び出せます。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

await db.items.byId("001")
await db.items.search("スピーカー", { where: { category: "音響" } })
```

[はじめに](getting-started.md)では、同じような設定で、空のフォルダから公開できる検索ページを作ります。

## AI エージェントで使う

Claude Code・Codex・Cursor などのエージェントに、SDB で検索を追加する手順を伝えるスキルがあります。プロジェクトのフォルダでインストールします。

```sh
npx skills add queria-io/static-db-builder
```

英語のドキュメントは npm のパッケージにも入っています（`node_modules/static-db-builder/docs/`）。エージェントは、使っているバージョンの説明を読めます。サイトの全ページの一覧は [llms.txt](https://sdb.staticdatabase.org/llms.txt) にあります。

## 次に読むもの

- [はじめに](getting-started.md): CSV から検索ページを作る
- [検索の種類を増やす](more-searches.md): 補完、SQL、似たものの検索を追加し、アプリを変えずに SQL のインデックスを変える
- [エンジンを選ぶ](guide/engines.md): データに合う検索とファイル形式の選び方
- [テーブルを検索する](guide/tables.md): 絞り込み、自由な条件、SQL
- [アプリから検索する](guide/apps.md): React、Cloudflare Workers、Node.js の例
- [検索結果を確認する](guide/check.md): ビルドのたびに期待する結果を確認する
- [デプロイして切り替える](guide/deploy.md): クラウドのストレージやサーバーに置く
- [データを定期的に更新する](guide/schedule.md): GitHub Actions で作り直して公開する
- [困ったとき](troubleshooting.md): エラーや、検索結果に出ない行の原因を調べる
- [設計](design.md): 用語、対象の範囲、本体とプラグインの構成

## staticdatabase.org との関係

[staticdatabase.org](https://staticdatabase.org) は、静的データベース全般と、その[パターン](https://staticdatabase.org/ja/patterns/)を解説するサイトです。運営者は SDB の開発者と同じです。SDB は、静的データベースを作るツールの一つです。
