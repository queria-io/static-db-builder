---
description: 検索したい内容から、使う関数を選ぶための一覧。大きいテーブルで測った結果もある。
sidebar:
  order: 11
---

# エンジンの比較

SDB には、検索の種類に合わせて、いくつかのファイル形式が用意されています。ファイル形式と、その読み方の組み合わせを「エンジン」と呼びます。`sdb.config.ts` で検索の関数を import すると、その関数のエンジンが使われます。

迷ったときは `static-db-builder/engine/parquet` を使ってください。多くの検索に対応し、どこに置いても動きます。

## 検索したい内容から選ぶ

どこにでも置けるもの:

| 検索したい内容 | 関数 | エンジン |
|---|---|---|
| ID やコード | [`exact()`](tables.md) | `parquet` |
| 名前の先頭や一部 | [`prefix()`、`contains()`](tables.md) | `parquet` |
| 表記が少し違う名前 | [`inverted()`](similar.md) | `parquet` |
| 値段の範囲などの自由な条件（小さいテーブル） | [`query()`、`sql()`](tables.md#自由な条件で検索する) | `parquet` |
| 地点を含む区域 | [`covers()`](places.md) | `parquet` |
| 地点に近い場所 | [`exact()` とマス目](places.md#近い順に検索する) | `parquet` |
| つながりのあるもの | [`exact()` と `many()`](graph.md) | `parquet` か `sstable` |
| 記事の中の言葉 | [`pagefind()`](articles.md) | `pagefind` |
| 格子状のデータの範囲 | [`grid()`](../reference/search.md#配列の範囲を読む) | `zarr`（試験中） |

ファイルの一部だけを読めるところに置く必要があるもの:

| 検索したい内容 | 関数 | エンジン |
|---|---|---|
| ID やコード（大きいテーブルを頻繁に更新する） | [`exact()`](../reference/search.md#キー順に並べた-1-つのファイルから検索する) | `sstable`（試験中） |
| 自由な条件（大きいテーブル） | [`sqlite()`](../reference/search.md#sql-でテーブルを検索する) | `sqlite`（試験中） |
| 意味や数値が近いもの | [`nearest()`](../reference/search.md#近いベクトルを検索する) | `vector`（試験中） |
| 地図のタイル | [`pmtiles()`](../reference/search.md#pmtiles-のファイルからタイルを読む) | `pmtiles` |

2 つ目のテーブルの検索は、Amazon S3、Google Cloud Storage、Cloudflare R2 で使えます。自分のサーバーでは、`local()` に `versioned: true` を付けたフォルダで使えます。

GitHub Pages のように、ファイルの一部を返せる静的ホスティングでも使えます。`host: { ...local(), range: true }` と書いてください。対応していないところに置こうとすると、ビルドが止まります。

試験中のエンジンは、リリースのたびにファイル形式や使い方が変わることがあります。

1 つのテーブルに、違うエンジンの検索をいくつでも付けられます。ファイルは同時に切り替わるので、どの検索も同じデータを使います。

## ID で検索する 2 つの方法

`exact()` は、Parquet と sstable の 2 つのエンジンにあります。返す行は同じで、ファイルの作り方が違います。

- Parquet は、行を多数の小さいファイルに分け、そのうちの 1 つを読みます。
- sstable は、1 つのファイルにまとめ、その一部を読みます。

多くのストレージは、ファイルを書く回数に応じて課金します。大きいテーブルを頻繁に更新する場合は、ファイルの少ない sstable のほうが安くなります。測った結果は[設計](../design.md)にあります。

## 自由な条件で検索する 3 つの方法

| | `query()` | `sql()` | `sqlite()` |
|---|---|---|---|
| 条件の書き方 | オブジェクト | SQL | SQL |
| 最初の検索で読む量 | テーブル全体 | 使うテーブルの全体 | 必要な部分だけ |
| テーブルの結合 | できない | できる | できない |
| 追加するパッケージ | なし | `squirreling` | `@journeyapps/wa-sqlite` |

テーブルが小さいときは `query()` を使います。全体をダウンロードできないほど大きいときは `sqlite()` を使い、よく使う条件に合わせて SQLite のインデックスを付けます。

### 大きいテーブルで測った結果

法人 582 万件、8 列のテーブルを SQLite のファイルにし、Node.js で検索しました。ファイルは同じマシンに置き、SQLite のインデックスを 2 つ付けています。

| クエリ | 読む回数 | 読む量 |
|---|---|---|
| 番号で法人を 1 件取得する | 4 | 64 KiB |
| 市区町村と法人の種類で絞った先頭 20 件 | 9 | 144 KiB |
| 市区町村と法人の種類で絞った件数（約 7.8 万件） | 15 | 1.4 MiB |
| 市区町村で絞った新しい順の 20 件（並べ替えに合うインデックスがない） | 4 MiB の上限で止まる | |

最初の検索では、ファイルを開くために、さらに 3 回、48 KiB を読みます。

検索にかかる時間は、ほとんどが読む回数で決まります。Cloudflare Workers から R2 のファイルを読むと、1 回に約 25 ms かかりました。一度読んだ部分はクライアントが覚えているので、同じ検索をもう一度実行すると読みません。サーバーでは、クライアントを使い続けるか、`createClient` に [`memory`](../reference/client.md#リクエストの間でバージョンを再利用する) を渡します。

同じテーブルの Parquet ファイル（zstd で圧縮）とは、次の違いがあります。

| | SQLite | Parquet |
|---|---|---|
| ファイルのサイズ | 745 MB | 93 MB |
| 都道府県ごとの件数 | 合うインデックスがなく、4 MiB の上限で止まる | 約 1 MB を読む |

数件を取り出すなら SQLite、テーブル全体を集計するなら Parquet が向いています。集計が中心の場合は、SDB を使わずに、Parquet や Iceberg のテーブルを DuckDB などで直接読んでください。

## 静的データベースのパターンとの対応

[staticdatabase.org](https://staticdatabase.org/ja/patterns/) では、静的データベースを 8 つのパターンに分けて説明しています。SDB の関数との対応は次のとおりです。

| パターン | 関数 | できないこと |
|---|---|---|
| テーブル型 | `exact()`、`prefix()`、`contains()`、`query()`、`sql()` | `query()` と `sql()` は、大きいテーブルに向かない |
| データベースファイル型 | `sqlite()`（試験中） | 複数のテーブルの結合。大きいテーブル全体の集計 |
| キーバリュー型 | `exact()` | |
| 全文検索型 | 記事は `pagefind()`、短い文字列は `contains()` と `inverted()` | 言葉とベクトルを組み合わせた検索 |
| ベクトル型 | `nearest()`（試験中） | 一部だけを読む検索。すべてのベクトルをダウンロードして比較する |
| 空間型 | 区域は `covers()`、タイルは `pmtiles()` | 指定した範囲に重なるものの検索 |
| 配列型 | `grid()`（試験中） | テーブル以外からの作成。1 つの点を 1 行にしたテーブルを使う |
| グラフ型 | `exact()` と `many()` | 何百段階も先までたどる検索。道路の経路には [Routes](https://github.com/queria-io/routes) を使う |

## 実際の API の設定

次の API はソースコードを公開しているので、`sdb.config.ts` を参考にできます。

| API | 検索するもの | エンジン | 置く場所 |
|---|---|---|---|
| [Company Resolver](https://github.com/queria-io/company-resolver/blob/main/worker/sdb.config.ts) | 商号、似た商号、法人番号から法人 | `parquet` | Workers の静的アセットか R2 |
| [Geocoder](https://github.com/queria-io/geocoder/blob/main/worker/sdb.config.ts) | 地域のコードから地番、町名、住居番号 | `sstable` | R2 |
| [Places](https://github.com/queria-io/places/blob/main/worker/sdb.config.ts) | 入力途中の地名、地点の近くの場所 | `parquet` | R2 |
| [Routes](https://github.com/queria-io/routes/blob/main/worker/sdb.config.ts) | 道路網のタイル | `pmtiles` | R2 |
| [Analytics](https://github.com/queria-io/analytics/blob/main/sdb.config.ts) | メッシュごとの人口と施設 | `sstable` と `parquet` | R2 |
| [Deflator](https://github.com/queria-io/deflator/blob/main/worker/sdb.config.ts) | 系列と地域ごとの物価指数 | `parquet` | Workers の静的アセット |
