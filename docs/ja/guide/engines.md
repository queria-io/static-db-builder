---
description: データに合う検索とファイル形式の選び方。ファイルの大きさと読取量の実測つき。
sidebar:
  order: 1
---

# エンジンを選ぶ

エンジンは、索引のファイル形式と、アプリからの読み方を決めます。`sdb.config.ts` で検索の関数を import すると、その関数のエンジンが使われます。1 つの表に、複数のエンジンの検索を付けられます。

初めは `static-db-builder/engine/parquet` を使います。表の検索の多くに対応し、どの置き場所でも動きます。次の表で別のエンジンが当てはまるときに、そのエンジンを使います。

| 何で探すか | 書き方 | エンジン | 索引を置ける場所 |
|---|---|---|---|
| ID やコード | `exact()` | `parquet` | どこでも |
| 名前の先頭や一部 | `prefix()`、`contains()` | `parquet` | どこでも |
| 表記が違うかもしれない名前 | [`inverted()`](similar.md) | `parquet` | どこでも |
| 地点（その地点を含む区域を探す） | [`covers()`](places.md) | `parquet` | どこでも |
| 自由な条件。表は全体をダウンロードできる大きさ | [`query()`、`sql()`](tables.md#自由な条件で検索する) | `parquet` | どこでも |
| 記事の中の言葉 | [`pagefind()`](articles.md) | `pagefind` | どこでも |
| ID。表が大きく、頻繁にデプロイする | [`exact()`](../reference/search.md#キー順に並べた-1-つのファイルから探す) | `sstable`（試験中） | クラウドのストレージ |
| 自由な条件。表は全体をダウンロードするには大きい | [`sqlite()`](../reference/search.md#sql-で表を検索する) | `sqlite`（試験中） | クラウドのストレージ |
| 意味や数値の近さ | [`nearest()`](../reference/search.md#近いベクトルを探す) | `vector`（試験中） | クラウドのストレージ |
| 格子の範囲 | [`grid()`](../reference/search.md#配列の範囲を読む) | `zarr`（試験中） | どこでも |
| 地図のタイルの位置 | [`pmtiles()`](../reference/search.md#pmtiles-のファイルからタイルを読む) | `pmtiles`（試験中） | クラウドのストレージ |
| もの同士のつながり | [`exact()` と `many()`](graph.md) | `parquet` か `sstable` | エンジンによる |

- 「クラウドのストレージ」は、ファイルの一部だけを返せる置き場所です。`s3()`、`gcs()`、`azureBlob()`、`r2()` のほか、`versioned: true` を付けたサーバーのフォルダも使えます。対応していない置き場所では、ビルドが止まります。
- 試験中のエンジンは、ファイル形式も含めて、どのリリースでも変わることがあります。`sqlite()` と `grid()` はバージョン 0.13.0 には入っておらず、次のリリースから使えます。
- 自分のデータでエンジンを比べる方法は、[検索の設定を比べて選ぶ](benchmark.md)にあります。

## 静的データベースのパターンから選ぶ

静的データベースは、検索方法によって [8 つのパターン](https://staticdatabase.org/ja/patterns/)に分けられます。それぞれを作る関数は次のとおりです。

| パターン | 関数 | 制限 |
|---|---|---|
| テーブル型 | `exact()`、`prefix()`、`contains()`、`query()`、`sql()` | `query()` と `sql()` は表の全体を読むので、小さい表に向く |
| データベースファイル型 | `sqlite()`（試験中） | 1 つのクエリで読めるのは 1 つの表。大きい表全体の集計は読取量の上限で止まる |
| キーバリュー型 | Parquet エンジンか sstable エンジン（試験中）の `exact()` | |
| 全文検索型 | 記事は `pagefind()`、名前などの短い文字列は `contains()` と `inverted()` | 言葉とベクトルを組み合わせる検索はない |
| ベクトル型 | `nearest()`（試験中） | すべてのベクトルと比べるので、アプリが全部をダウンロードする |
| 空間型 | 区域は `covers()`、タイルは `pmtiles()`（試験中） | 指定した範囲と重なる地物の検索はない |
| 配列型 | `grid()`（試験中） | 1 行を 1 つのセルとした表から作る |
| グラフ型 | `exact()` と `many()` | 数ステップ先までの検索に向く。道路の経路には [Routes](https://github.com/queria-io/routes) を使う |

複数のパターンを組み合わせるには、1 つの表に検索をいくつか付けます。ファイルはまとめて作られ、同時に切り替わるので、どの検索も同じバージョンのデータを使います。

## ID で行を引く

Parquet エンジンの `exact()` は、行を多数の小さいファイルに分け、1 回の検索でそのうち 1 つを読みます。sstable エンジンの `exact()` は、1 つのファイルに書き、その一部を読みます。

返す行はどちらも同じです。sstable エンジンは書き込むファイルがずっと少ないので、書き込みの回数で課金されるストレージに頻繁にデプロイする場合に向いています。実測は[設計](../design.md)にあります。

## 自由な条件で探す

検索の条件をアプリが呼び出すときに決める方法は、3 つあります。

| | `query()` | `sql()` | `sqlite()` |
|---|---|---|---|
| 条件の書き方 | オブジェクト（TypeScript が型を検査） | SQL | SQL |
| 初回の検索で読む量 | 表の全体 | 使う表の全体 | ファイルのうち、クエリに必要な部分 |
| 表の結合 | できない | できる | できない |
| アプリに追加するパッケージ | なし | `squirreling` | `@journeyapps/wa-sqlite` |

表が小さいうちは `query()` を使います。全体をダウンロードするには大きい表なら `sqlite()` を使い、よく使う条件のインデックスを付けます。

### 大きい表での SQLite と Parquet

法人 582 万件、8 列の表で測った値です。ファイルを同じマシンに置き、Node.js で測りました。SQLite のファイルにはインデックスが 2 つあります。

| | SQLite | Parquet（zstd） |
|---|---|---|
| ファイルの大きさ | 745 MB | 93 MB |
| 都道府県ごとの件数 | 使えるインデックスが無く、4 MiB の上限で止まる | 約 1 MB を読む |

| SQLite のファイルへのクエリ | 読み取り回数 | 読取量 |
|---|---|---|
| 番号で法人を 1 件引く | 4 | 64 KiB |
| 市区町村と法人の種類で絞った先頭 20 件 | 9 | 144 KiB |
| 市区町村と法人の種類で絞った件数（約 7.8 万件） | 15 | 1.4 MiB |
| 市区町村で絞った新しい順の 20 件（並べ替えに使えるインデックスが無い） | 4 MiB の上限で止まる | |

初回のクエリはファイルを開くので、読み取りが 3 回、48 KiB 増えます。

クエリの時間は、ほぼ読み取りの回数で決まります。Cloudflare Workers でファイルを R2 に置いた場合、1 回の読み取りは約 25 ms でした。クライアントは読んだ部分を保持します。サーバーがクライアントを 1 つ使い続けるか、`createClient` に [`memory`](../reference/client.md#要求の間でバージョンを使い回す) を渡すと、同じクエリには読み取りなしで答えます。

条件に合うインデックスがあれば、SQLite は大きいファイルからでも少ない読取量で数件の行を返します。Parquet はファイルが小さく、表全体の集計に向いています。そのような分析では、索引を作らずに、Parquet や Iceberg の表を DuckDB などで読みます。

## 実際の API の設定

次の API はソースコードを公開していて、`sdb.config.ts` を読めます。

| API | 探すもの | エンジン | 置き場所 |
|---|---|---|---|
| [Company Resolver](https://github.com/queria-io/company-resolver/blob/main/worker/sdb.config.ts) | 商号、似た商号、法人番号から法人 | `parquet` | Workers の静的アセットか R2 |
| [Geocoder](https://github.com/queria-io/geocoder/blob/main/worker/sdb.config.ts) | 地域のコードから地番、町名、住居番号 | `sstable` | R2 |
| [Places](https://github.com/queria-io/places/blob/main/worker/sdb.config.ts) | 入力途中の地名、地点の近くの場所 | `parquet` | R2 |
| [Routes](https://github.com/queria-io/routes/blob/main/worker/sdb.config.ts) | 道路網のタイル | `pmtiles` | R2 |
| [Analytics](https://github.com/queria-io/analytics/blob/main/sdb.config.ts) | メッシュごとの人口と施設 | `sstable` と `parquet` | R2 |
| [Deflator](https://github.com/queria-io/deflator/blob/main/worker/sdb.config.ts) | 系列と地域ごとの物価指数 | `parquet` | Workers の静的アセット |
