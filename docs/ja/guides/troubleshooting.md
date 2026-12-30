---
description: SDB のビルドエラー、アプリ実行時エラー、検索結果が出ない・遅いときの原因と対処法。
sidebar:
  order: 16
---

# トラブルシューティング

表示されたエラーメッセージで、このページ内を検索（`Ctrl+F` / `Cmd+F`）してください。

## sdb build のエラー

ビルドが失敗しても、既存のインデックスは上書きされずそのまま使えます。

### The source no longer matches sdb.generated.ts

```text
Error: The source no longer matches src/sdb.generated.ts:
  items.id: integer() -> text()
```

推論された列の型が変わっています。この例では、これまで整数のみだった `id` 列に整数以外の値が混入しています。`A12` のような値が 1 件でもあると列全体が文字列型になります。また、`null`（CSV の空セルなど）が 1 件でも入ると、`text()` から `nullable(text())` へ変化します。

- データの誤りである場合は、元データを修正して再ビルドしてください。
- 意図した変更である場合は、`npx sdb build --update` を実行してアプリの型チェックを行い、新しいインデックスと一緒にアプリを公開してください。

データの値によって型が自動変化するのを防ぐには、`sdb.config.ts` で[列の型](../reference/config.md#列の型)を明示してください。

### cannot be read as CSV

```text
Error: items.csv, line 3002: Original Line: 9
Expected Number of Columns: 2 Found: 1
```

ヘッダー行と列数が異なる行があるか、引用符（`"`）が閉じていません。行番号が表示されない場合は、次の点も確認してください。

- 1 行目に列名があるか（列名の上のタイトル行・注記・空行は削除してください）。
- ファイル全体で改行コードが統一されているか（複数ツールで編集すると CRLF と LF が混在することがあります）。
- 区切り文字がカンマになっているか（タブやセミコロン区切りは読み込めません）。

### unknown column

```text
Error: indexes.items.search: unknown column dept. Found: id, title, department
```

`sdb.config.ts` に指定した列がテーブルに存在しません。利用可能な列名は `Found` の後ろに表示されます（大文字・小文字も区別されます）。

### file size budget

```text
Error: file size budget: 1202 > destination.limits.maxFile=1000 bytes. Increase buckets or change the host.
```

インデックスの 1 ファイルが配信先の上限サイズを超えています。`select` で結果に含める列を絞るか、1 ファイル 1 GiB まで扱える[クラウドストレージ](deploy.md#クラウドストレージに置く)を使用してください。

### invalid byte estimate or no partition budget

インデックスのパーティション分割に必要なファイル数が配信先の[ファイル数上限](../reference/hosts.md#上限)を超えるか、テーブルのサイズ見積もりからパーティション予算を割り当てられませんでした。使っていない検索設定を削除するか、ファイル数上限のない[クラウドストレージ](deploy.md#クラウドストレージに置く)を使用してください。

### needs a package

`pagefind()` や `sql()` などの検索エンジンには追加パッケージが必要です。エラーメッセージに表示されたコマンドでインストールしてください。

### Out of memory

ビルドで使用できるメモリは既定で 2 GiB までです。大きなテーブルでは、`sdb.config.ts` に `limits: { buildMemoryBytes: 8 * 1024 ** 3 }` のように指定して上限を引き上げてください。

## アプリのエラー

アプリ側のコードでエラーの種類を分岐する場合は、変更される可能性があるエラーメッセージではなく `SdbError` の `code` を使用してください。コード一覧は[エラー](../reference/client.md#エラー)を参照してください。

### The content of … is not a file of the index

（`SDB_READ_FAILED`）

```text
The content of sdb/manifest.json is not a file of the index: Unexpected token '<', "<!doctype "... is not valid JSON. The server must answer with 404 when a file is not there, not with a page.
```

Parquet ファイルの読み込み時は、メッセージの途中が `parquet file invalid (footer != PAR1)` になります。

サーバーがインデックスファイルではなく HTML ページ（SPA のフォールバックなど）を返しています。`manifest.json` の URL をブラウザで直接開き、実際の応答を確認してください。

- シングルページアプリ向けのサーバーは存在しないパスに `index.html` を返すことがあります。インデックスのフォルダ配下では 404 を返すように設定してください。Vite 開発サーバーでは `vite.config.ts` に `appType: "mpa"` を設定します。
- サイトをサブパス配下で公開している場合は、`from: "/<リポジトリ名>/"` のようにパスを指定してください。
- サーバーにインデックスが配置されていない場合は、`sdb build` のあとにアプリをビルドし、`public/sdb/` がデプロイ対象に含まれているか確認してください。

### missing index version

（`SDB_MISSING_FILE`）

`from` に指定した URL にインデックスが見つかりません。`sdb/` フォルダを含む親ディレクトリの URL を指定してください（`from` の末尾に `sdb/` は含めません）。

### missing current/….json

（`SDB_MISSING_FILE`）

現在のアプリのスキーマ・検索設定に対応するインデックスがストレージにありません。`from` の URL（`host` に `prefix` を設定している場合はそのプレフィックスも含む）を確認してください。URL が正しい場合は、前回のデプロイ後に検索設定または列を変更しているため `sdb deploy` を実行してください。詳しくは[検索や列を変えたとき](deploy.md#検索や列を変えたとき)を参照してください。

### 403 sdb/manifest.json

（`SDB_READ_FAILED`）

403 はファイルの読み取り権限がないことを意味します。バケットが公開設定になっているか（またはサーバー実行環境に読み取り権限があるか）確認してください。ファイルが存在しない場合にも 403 を返すストレージがあるため、`from` の URL もあわせて確認してください。

### Failed to fetch

（`SDB_READ_FAILED`）

接続に失敗したか、ブラウザがリクエストをブロックしました。インデックスがページと異なるオリジンにある場合は、ストレージの CORS 設定で `GET` と `Range` ヘッダーを許可してください。詳しくは[クラウドストレージに置く](deploy.md#クラウドストレージに置く)を参照してください。

### Missing index file

（`SDB_MISSING_FILE`）

```text
Error: Missing index file sdb/parquet/items/byId/0.parquet. The index is not complete, or the app uses a version that was deleted.
```

ページを開いたあとに別のデプロイが行われ、以前のファイルが削除されています。ページを再読み込みすると解消します。クラウドストレージで `sdb versions prune` を使う場合は最低 2 バージョンを残してください。再読み込みしても解消しない場合は、一部ファイルのアップロードが漏れています。

### incompatible index

（`SDB_INCOMPATIBLE_INDEX`）

インデックスと `sdb.generated.ts` が異なる設定または互換性のない SDB バージョンで生成されています。`npx sdb build` を実行し、インデックスとアプリをセットでデプロイしてください。

### id expects an integer

（`SDB_INVALID_ARGUMENT`）

整数型の列に対して文字列など異なる型の値が渡されています。URL パラメータは文字列として取得されるため、`Number(id)` のように数値へ変換してから渡してください。

### Pass range to createClient

（`SDB_INVALID_ARGUMENT`）

`sqlite()` と `nearest()` はファイルの部分読み取りを行います。`createClient` に独自の `files` を渡す場合は、部分読み取り用の `range` 関数もあわせて渡してください。実装例は [SQLite での SQL 検索](sqlite.md#sql-で検索する)の `sql.ts` を参照してください。`from` に URL を渡す場合はどちらも不要です。

### The query read more than 4194304 bytes

（`SDB_READ_FAILED`）

SQL 検索は読み取りデータ量が 4 MiB を超えると停止します。`sqlite()` の `indexes` に `where` で使う列から始まるインデックスを追加してください。それでも不足する場合は、検索の第 3 引数に `{ maxReadBytes }` を渡して上限を引き上げます。

### contains requires at least 2 characters

（`SDB_INVALID_ARGUMENT`）

`contains()` は 1 文字では検索できません。[はじめに](../getting-started.md#2-検索インデックスの設定)のように 2 文字以上入力されるまで検索をスキップするか、`prefix()` を使用してください。

## 行が検索結果に出ない

- `exact` はデータと完全一致する値のみを検索します（`lamp` では `"Lamp"` に一致しません）。大文字・小文字を区別せずに検索したい場合は、`normalize: []` を付けずに `contains` または `prefix` を使用してください。
- `where` に渡した値がデータ内の値と一致しているか確認してください。データに存在しない値を渡してもエラーにならず、空の結果が返ります。
- 更新前のデータが表示される場合はページを再読み込みしてください。変わらない場合は `manifest.json` に `Cache-Control: no-cache` が付与されているか確認してください。
- クラウドストレージ利用時に検索設定や列を変更した場合は、アプリのデプロイも必要です。デプロイするまで公開中のアプリは前のインデックスを読み続けます。詳しくは[検索や列を変えたとき](deploy.md#検索や列を変えたとき)を参照してください。

必ず返るべき行を [`check.expect`](check.md) に登録しておくと、ビルドごとに自動検証できます。

## 検索が遅い、読み取りデータ量が多い

次の項目を順に確認してください。

1. `createClient` を 1 回だけ呼び出して使い回していますか？検索のたびに生成すると、キャッシュが効かず同じデータを何度も読み込んでしまいます。
2. `select` に画面表示へ使わない列を含めていませんか？
3. 常に `where` で絞り込む列を `filterBy` に指定していますか？
4. 大きなテーブルで `query()` を使っていませんか？`query()` はテーブル全体を読み込むため、検索対象の列が決まっている場合は `exact`・`prefix`・`contains` を使用してください。

`createClient` に `onRead` を渡すと、読み取りごとのファイル、サイズ、時刻を確認できます。

```ts
const db = await createClient(search, {
  from: "https://data.example.com/",
  onRead: (path, bytes, { start, end, offset }) =>
    console.log(path, offset ?? "", bytes, start.toFixed(), end.toFixed()),
})
```

`start` と `end` を比べると、どの読み取りが並行して進んだかが分かります。ある読み取りが別の読み取りの終了後に始まった場合、先の読み取りの結果を待っていた可能性があります。時刻だけでは、この依存関係は断定できません。最初に読むのは manifest とインデックスのファイルで、行のデータは最後に読みます。

応答時間やコストを抑えられる設定は、[`sdb optimize`](optimize.md) で探索できます。

## 解決しない場合

解決しない場合は、エラーメッセージ全文、SDB のバージョン、`sdb.config.ts` の内容を添えて [GitHub Issue](https://github.com/udus122/static-db-builder/issues) を作成してください。
