---
description: static-db-builder を更新しても変わらないものと、変わることがあるもの。
sidebar:
  order: 10
---

# 互換性

バージョンが 0.x の間は、どのリリースでも API とインデックスの形式が変わることがあります。変更点はリリースノートに書きます。

1.0 からは、このページで約束した内容を変えるリリースで、2.0 のようにメジャーバージョンを上げます。

## 約束するもの

| 対象 | 約束の内容 |
|---|---|
| 設定 | `sdb.config.ts` の項目と、`static-db-builder/config`、`source/*`、`engine/parquet`、`engine/pmtiles`、`host/*`、`preset/*` から import する関数とその設定は、そのまま使える |
| クライアント | `static-db-builder/client` の関数、クライアントの検索、その引数、結果の形は変わらない。項目や設定が増えることはある |
| エラー | [エラーコード](client.md#エラー)は変わらない。メッセージは変わることがある |
| 生成ファイル | 同じメジャーバージョンの前のリリースで生成したファイルを、クライアントが読める。ビルドし直すと内容は変わることがある |
| インデックス | 同じメジャーバージョンの前のリリースで作ったインデックスを、クライアントが読める。後のリリースで作ったインデックスには、新しいクライアントが必要なことがある。その場合は[組み合わせの番号](../guide/deploy.md#検索や列を変えたとき)が変わるので、公開中のアプリは読めるインデックスを読み続ける |
| コマンド | コマンド、オプション、成功か失敗かは変わらない。表示する文は変わることがある |

## どのリリースでも変わることがあるもの

- 試験的なエンジンの `sstable`、`vector`、`sqlite`、`zarr` と、Pagefind のエンジン
- `static-db-builder/plugin`、`static-db-builder/build`、`static-db-builder/check`、`static-db-builder/audit`。プラグインには `@duckdb/node-api` の接続を渡すので、その API は DuckDB の変更に従う
- `static-db-builder/engine/parquet/internals` と、[内部の仕組みと低レベル API](internals.md) の宣言
- `static-db-builder/source/fdl`。0.x の `@queria-io/fdl` に依存しているため
- export しているが、このサイトで説明していない名前
- インデックスのファイルの分け方と、読み取りの回数と量

## ほかのソフトウェアに従うもの

- `order`、`views()`、`csv()` の型は DuckDB の SQL で書きます。DuckDB の更新で、式の意味が変わることがあります。
- `sql()` で使える SQL は、[Squirreling](https://github.com/hyparam/squirreling) が対応している範囲です。
- タイムゾーンの無い日時は UTC として読みます。
- ビルドには Node.js 22.18 以降が必要です。サポートが終わった Node.js のバージョンは、マイナーリリースで対象から外すことがあります。
