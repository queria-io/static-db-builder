---
description: 用途に応じた検索関数とエンジンの選び方、大規模テーブルでの計測結果。
sidebar:
  order: 1
---

# エンジンの比較

SDB では検索の種類に合わせて複数のストレージエンジンを用意しています。ファイル形式とそれを読み込むクライアント実装の組み合わせを「エンジン」と呼び、`sdb.config.ts` で検索関数を import すると対応するエンジンが自動的に使われます。

迷ったときは `static-db-builder/engine/parquet` を選んでください。多くの検索パターンに対応しており、どの静的ホスティングでも動作します。

## 用途から選ぶ

### HTTP Range が不要なエンジン

| 用途 | 検索関数 | エンジン |
|---|---|---|
| ID やコードによる完全一致 | [`exact()`](tables.md) | `parquet` |
| 前方一致（オートコンプリート）や部分一致 | [`prefix()`、`contains()`](tables.md) | `parquet` |
| 表記ゆれやタイポを含むあいまい検索 | [`inverted()`](similar.md) | `parquet` |
| 価格帯などの自由な条件・並べ替え・結合（小規模テーブル） | [`query()`、`sql()`](tables.md#自由な条件で検索する) | `parquet` |
| 指定した地点を含む区域の検索 | [`covers()`](places.md) | `parquet` |
| 地点に近い場所の検索 | [`exact()` とグリッドセル](places.md#近い順に検索する) | `parquet` |
| ノード間のつながりをたどる探索 | [`exact()` と `many()`](graph.md) | `parquet` または `sstable` |
| 記事などの全文検索 | [`pagefind()`](articles.md) | `pagefind` |
| 格子状（配列）データの範囲取得 | [`grid()`](../reference/search.md#配列の範囲を読む) | `zarr`（試験中） |

### HTTP Range が必要なエンジン

| 用途 | 検索関数 | エンジン |
|---|---|---|
| ID やコードによる完全一致（更新頻度が高い大規模テーブル） | [`exact()`](../reference/search.md#キー順に並べた-1-つのファイルから検索する) | `sstable`（試験中） |
| SQL による自由な条件検索（大規模テーブル） | [`sqlite()`](../reference/search.md#sql-でテーブルを検索する) | `sqlite`（試験中） |
| 意味や数値が近いベクトルの検索 | [`nearest()`](../reference/search.md#近いベクトルを検索する) | `vector`（試験中） |
| 地図や道路網のタイル取得 | [`pmtiles()`](../reference/search.md#pmtiles-のファイルからタイルを読む) | `pmtiles` |

2 つ目の表にあるエンジンは、HTTP Range リクエスト対応のホスティングが必要です。Amazon S3、Google Cloud Storage、Cloudflare R2 でそのまま動作し、自前サーバーでは `local()` に `versioned: true` を指定したディレクトリで使えます。

GitHub Pages のような HTTP Range リクエスト対応の静的ホスティングでも、`host: { ...local(), range: true }` と設定すれば利用できます。非対応の配信先を指定した場合はビルドエラーになります。

試験中のエンジンは、今後のリリースでファイル形式や API が変更されることがあります。

1 つのテーブルに異なるエンジンの検索インデックスを複数組み合わせることも可能です。インデックスファイルはまとめて切り替わるため、どのクエリでも常に同じバージョンのデータを参照します。

## ID 検索の比較: Parquet と sstable

`exact()` は `engine/parquet` と `engine/sstable` の両方に用意されています。返される行は同じですが、ファイルの構成が異なります。

- **Parquet** は行を多数の小さなファイルに分割し、クエリ時に該当する 1 ファイルを読み込みます。どの静的ホスティングでも動作し、コールドスタート時の初回クエリが高速です。
- **sstable** は全行を 1 つのソート済みファイルにまとめ、HTTP Range リクエストで必要な範囲だけを読み込みます。初回クエリ時の読み取りデータ量はやや増えますが、更新時のファイル書き込み回数を大幅に抑えられます。

クラウドストレージの多くは書き込み回数に応じて課金されるため、大規模テーブルを頻繁に更新する場合は sstable のほうが低コストです（583 万行のテーブルで 1 回の更新あたり 32,771 回に対し 11 回）。設計上の位置づけは[エンジンの分割方針](../(developers)/design.md#エンジンの分割方針)を参照してください。

## 自由な条件検索の比較: `query()`・`sql()`・`sqlite()`

| | `query()` | `sql()` | `sqlite()` |
|---|---|---|---|
| 条件の指定方法 | オブジェクト | SQL | SQL |
| 初回クエリの読み取りデータ量 | テーブル全体 | 参照するテーブル全体 | 必要なページのみ |
| テーブルの結合 | 不可 | 可 | 不可 |
| 追加パッケージ | なし | `squirreling` | `@journeyapps/wa-sqlite` |

小規模テーブルには `query()` を使ってください。全体をダウンロードできない規模のテーブルでは `sqlite()` を選び、よく使う検索条件に合わせて SQLite のインデックスを定義します。

### 大規模データでのベンチマーク

法人 582 万件（8 列、SQLite インデックス 2 つ）のテーブルを SQLite ファイルに変換し、ローカルファイルに対して Node.js からクエリを実行した計測結果です。

| クエリ | 読み取り回数 | 読み取りデータ量 |
|---|---|---|
| 法人番号で 1 件取得 | 4 | 64 KiB |
| 市区町村と種別で絞った先頭 20 件 | 9 | 144 KiB |
| 市区町村と種別で絞った件数（約 7.8 万件） | 15 | 1.4 MiB |
| 市区町村で絞った新しい順 20 件（並べ替えに合うインデックスなし） | デフォルトの上限（`maxReadBytes`: 4 MiB）で停止 | — |

条件に合う少数の行を取り出す用途には SQLite、テーブル全体の集計には Parquet が適しています。大規模テーブルの集計が主目的の場合は、SDB を使わず Parquet や Iceberg テーブルを DuckDB などで直接読み込んでください。

## 静的データベースのパターンとの対応

[staticdatabase.org](https://staticdatabase.org/ja/patterns/) では静的データベースを 8 つのパターンに分類しています。SDB の検索関数との対応と現時点の制限は次のとおりです。

| パターン | 検索関数 | 制限事項 |
|---|---|---|
| テーブル型 | `exact()`、`prefix()`、`contains()`、`query()`、`sql()` | `query()` と `sql()` はテーブル全体を読み込むため大規模テーブルには不向き |
| データベースファイル型 | `sqlite()`（試験中） | 単一テーブルのみ（結合不可）。大規模テーブル全体の集計には不向き |
| キーバリュー型 | `exact()` | — |
| 全文検索型 | 記事は `pagefind()`、短い文字列は `contains()` と `inverted()` | キーワードとベクトルを組み合わせたハイブリッド検索には未対応 |
| ベクトル型 | `nearest()`（試験中） | 部分読み込みには未対応。初回クエリ時に全ベクトルをダウンロードして比較 |
| 空間型 | 区域は `covers()`、タイルは `pmtiles()` | 任意の矩形範囲に重なるオブジェクトの検索には未対応 |
| 配列型 | `grid()`（試験中） | 入力はテーブル形式のみ（1 セルを 1 行として表現） |
| グラフ型 | `exact()` と `many()` | 何百ホップもたどる深い探索には不向き。道路経路には [Routes](https://github.com/queria-io/routes) を利用 |

## 実際の API 設定例

以下の公開 API は本番環境で SDB を利用しています。各リポジトリの `sdb.config.ts` を参考にできます。

| API | 検索対象 | エンジン | 配信先 |
|---|---|---|---|
| [Company Resolver](https://github.com/queria-io/company-resolver/blob/main/worker/sdb.config.ts) | 商号・あいまい商号・法人番号からの法人検索 | `parquet` | Workers 静的アセットまたは R2 |
| [Geocoder](https://github.com/queria-io/geocoder/blob/main/worker/sdb.config.ts) | 地域コードからの地番・町名・住居番号検索 | `sstable` | R2 |
| [Places](https://github.com/queria-io/places/blob/main/worker/sdb.config.ts) | 地名のオートコンプリートと周辺検索 | `parquet` | R2 |
| [Routes](https://github.com/queria-io/routes/blob/main/worker/sdb.config.ts) | 道路網タイル | `pmtiles` | R2 |
| [Analytics](https://github.com/queria-io/analytics/blob/main/sdb.config.ts) | メッシュごとの人口・施設データ | `sstable` と `parquet` | R2 |
| [Deflator](https://github.com/queria-io/deflator/blob/main/worker/sdb.config.ts) | 系列・地域ごとの物価指数 | `parquet` | Workers 静的アセット |
