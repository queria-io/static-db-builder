---
description: static-db-builder のバージョンアップにおける互換性ポリシーと変更対象。
sidebar:
  order: 6
---

# 互換性

`static-db-builder` が `0.x` の間は、アップデートに伴いコードの修正やインデックスの再ビルドが必要になる場合があります。更新前にリリースノートを確認してください。

`1.0` 以降、以下の表に記載した領域は同一メジャーバージョン内で互換性を維持します。これらに破壊的変更が入る場合はメジャーバージョン（`2.0` など）を上げます。

## 1.0 から変わらないもの

| 対象 | 説明 |
|---|---|
| 設定 | `sdb.config.ts` の設定項目と、`static-db-builder/config`、`source/*`、`engine/parquet`、`engine/pmtiles`、`host/*`、`preset/*` から import する関数とオプションの互換性を維持 |
| クライアント | `static-db-builder/client` の関数、クライアントの検索メソッド、引数、戻り値の構造を維持（任意項目やオプションが追加されることはある） |
| エラー | [エラーコード](client.md#エラー)を維持（エラーメッセージ文面は変更される場合あり） |
| 生成ファイル | 同一メジャーバージョンの古いリリースで生成した `sdb.generated.ts` を新しいクライアントで読み込み可能（再ビルド時に生成コードは変わり得る） |
| インデックス | 同一メジャーバージョンの古いリリースでビルドしたインデックスを新しいクライアントで読み込み可能。新しいリリースでビルドしたインデックスが新クライアントを要する場合、公開中アプリは[前のインデックスを読み続ける](../guides/deploy.md#検索や列を変えたとき) |
| CLI | コマンド名、オプション名、成否を示す終了コードを維持（標準出力の文面は変更される場合あり） |

## 1.0 以降も変更される可能性があるもの

- 試験中のエンジン（`sstable`、`vector`、`sqlite`、`zarr`）および Pagefind エンジン
- プラグイン・スクリプト向けエントリーポイント（`static-db-builder/plugin`、`static-db-builder/build`、`static-db-builder/check`、`static-db-builder/audit`）
- `static-db-builder/engine/parquet/internals` および[内部構造と低レベル API](internals.md) の API
- `static-db-builder/source/fdl`（依存する `@queria-io/fdl` が `0.x` のため）
- import 可能であってもこのサイトに記載されていないエクスポート
- インデックスのファイル分割方式、読み取り回数、読み取りデータ量

## ほかのソフトウェアで決まるもの

- `order`、`views()`、`csv()` の型指定は DuckDB SQL によるため、DuckDB の更新で式の評価結果が変わることがあります。
- `sql()` で使える構文は [Squirreling](https://github.com/hyparam/squirreling) の対応範囲に依存します。
- タイムゾーン情報のない日時は UTC として解釈されます。
- ビルドには Node.js 22.18 以降が必要です。公式サポートが終了した Node.js バージョンはマイナーリリースでサポートを終了することがあります。
