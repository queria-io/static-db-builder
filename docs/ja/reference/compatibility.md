---
description: static-db-builder を更新しても変わらないものと、変わることがあるもの。
sidebar:
  order: 10
---

# 互換性

SDB のバージョンが 0.x の間は、更新すると、書き直しやビルドのやり直しが必要になることがあります。変更点はリリースノートで確認してください。

1.0 からは、同じメジャーバージョンの中では、次の表の内容を変えません。変えるときは、2.0 のようにメジャーバージョンを上げます。

## 1.0 から変わらないもの

| 対象 | 内容 |
|---|---|
| 設定 | `sdb.config.ts` の項目と、`static-db-builder/config`、`source/*`、`engine/parquet`、`engine/pmtiles`、`host/*`、`preset/*` から import する関数とその設定は、そのまま使える |
| クライアント | `static-db-builder/client` の関数、クライアントの検索、その引数、結果の形は変わらない。項目や設定が増えることはある |
| エラー | [エラーコード](client.md#エラー)は変わらない。メッセージは変わることがある |
| 生成ファイル | 同じメジャーバージョンの前のリリースで生成したファイルを、クライアントが読める。ビルドし直すと内容は変わることがある |
| インデックス | 同じメジャーバージョンの前のリリースで作ったインデックスを、クライアントが読める。後のリリースで作ったインデックスには、新しいクライアントが必要なことがある。その場合、公開中のアプリは[前のインデックスを読み続ける](../guide/deploy.md#検索や列を変えたとき) |
| コマンド | コマンドとオプションの名前、成功か失敗かを表す終了コードは変わらない。表示する文は変わることがある |

## 1.0 からも変わることがあるもの

- 試験中のエンジンの `sstable`、`vector`、`sqlite`、`zarr` と、Pagefind のエンジン
- プラグインやスクリプトを書くための `static-db-builder/plugin`、`static-db-builder/build`、`static-db-builder/check`、`static-db-builder/audit`
- `static-db-builder/engine/parquet/internals` と、[内部の仕組みと低レベル API](internals.md) の宣言
- `static-db-builder/source/fdl`。使っている `@queria-io/fdl` が 0.x のため
- import できても、このサイトで説明していない名前
- インデックスのファイルの分け方と、読み取りの回数と量

## ほかのソフトウェアで決まるもの

- `order`、`views()`、`csv()` の型は DuckDB の SQL で書きます。DuckDB の更新で、式の結果が変わることがあります。
- `sql()` で使える SQL は、[Squirreling](https://github.com/hyparam/squirreling) が対応している範囲です。
- タイムゾーンの無い日時は UTC として読みます。
- ビルドには Node.js 22.18 以降が必要です。Node.js の公式のサポートが終わったバージョンは、マイナーリリースで使えなくすることがあります。
