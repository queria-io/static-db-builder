---
description: SDB のエラーや、検索結果に行が出ないときの原因と直し方。
sidebar:
  order: 6
---

# トラブルシューティング

表示されたエラーの文で、このページの中を検索してください。ビルドに失敗しても、前のインデックスはそのまま使えます。

## sdb build のエラー

### The source no longer matches sdb.generated.ts

```text
Error: The source no longer matches src/sdb.generated.ts:
  items.id: integer() -> text()
```

列の型が変わりました。この例では、整数だった `id` 列に、整数ではない値が入っています。`A12` のような値が 1 つでもあると、列全体が文字列になります。空欄が入ったときも、型が `text()` から `nullable(text())` に変わります。

- 値が間違っているときは、元データを直してビルドし直します。
- 正しい変更なら、`npx sdb build --update` を実行し、アプリの型を検査してから、新しいインデックスと一緒にアプリを公開します。

値によって型が変わらないようにするには、設定で[列の型](reference/config.md#列の型)を指定します。

### cannot be read as CSV

```text
Error: items.csv, line 3002: Original Line: 9
Expected Number of Columns: 2 Found: 1
```

ほかの行と列の数が違う行があるか、引用符（`"`）が閉じていません。行番号が出ないときは、次の点も確認します。

- 1 行目に列名がある。列名の上にある表題、注記、空行は消します。
- すべての行の改行コードが同じである。複数のツールで編集したファイルには、CRLF と LF が混ざることがあります。
- 値をカンマで区切っている。タブやセミコロンで区切ったファイルは読めません。

### unknown column

```text
Error: indexes.items.search: unknown column dept. Found: id, title, department
```

設定に書いた列が、テーブルにありません。`Found` の後ろに、使える列の名前が出ています。大文字と小文字も同じにしてください。

### file size budget

```text
Error: file size budget: 1202 > destination.limits.maxFile=1000 bytes. Increase buckets or change the host.
```

インデックスのファイルの 1 つが、置く場所の上限より大きくなりました。`select` で検索結果の列を減らすか、1 ファイル 1 GiB まで置ける[クラウドのストレージ](guide/deploy.md#クラウドのストレージに置く)を使います。

### invalid byte estimate or no partition budget

インデックスのファイルの数が、置く場所の[上限](reference/hosts.md#上限)を超えます。使わない検索を設定から消すか、ファイルの数に上限のない[クラウドのストレージ](guide/deploy.md#クラウドのストレージに置く)を使います。

### needs a package

`pagefind()` や `sql()` などの検索には、別のパッケージが必要です。エラーの文に出ているコマンドでインストールしてください。

### メモリ不足

ビルドで使うメモリは、2 GiB までに制限されています。大きいテーブルでは、設定に `limits: { buildMemoryBytes: 8 * 1024 ** 3 }` のように書いて増やします。

## アプリのエラー

アプリのコードでエラーの種類を判定するときは、文ではなく `code` を使ってください。[エラー](reference/client.md#エラー)に一覧があります。

### The content of … is not a file of the index

```text
The content of sdb/manifest.json is not a file of the index: Unexpected token '<', "<!doctype "... is not valid JSON. The server must answer with 404 when a file is not there, not with a page.
```

インデックスのほかのファイルでは、文の途中が `parquet file invalid (footer != PAR1)` になります。

サーバーが、インデックスのファイルの代わりに HTML のページを返しました。`manifest.json` の URL をブラウザで開くと、サーバーが何を返しているかを確認できます。

- シングルページアプリのサーバーは、存在しないパスに `index.html` を返します。インデックスのフォルダでは 404 を返すようにします。Vite の開発サーバーでは、`vite.config.ts` に `appType: "mpa"` を書きます。
- サイトがサブフォルダにあるときは、`from: "/<リポジトリ名>/"` のようにフォルダを書きます。
- インデックスがサーバーにないときは、`sdb build` を実行してからアプリをビルドします。アップロードするファイルに `public/sdb/` が入っているかも確認してください。

### missing index version

`from` に書いた URL に、インデックスがありません。`sdb/` が入っているフォルダの URL を書いているか確認してください。`sdb/` は URL に含めません。

### missing current/….json

このアプリで使えるインデックスが、ストレージにありません。`from` の URL を確認してください。`host` に `prefix` を書いているときは、URL にも必要です。URL が正しいときは、最後のデプロイのあとに検索か列を変えています。`sdb deploy` を実行してください。[検索や列を変えたとき](guide/deploy.md#検索や列を変えたとき)

### 403 sdb/manifest.json

403 は、ファイルを読む権限がないことを表します。バケットが公開されているか確認してください。ファイルが存在しないときにも 403 を返すストレージがあるので、`from` の URL も確認してください。

### Failed to fetch

接続できなかったか、ブラウザが通信を止めました。インデックスがページと別のドメインにあるときは、ストレージの CORS の設定で `GET` と `Range` ヘッダーを許可してください。[クラウドのストレージに置く](guide/deploy.md#クラウドのストレージに置く)

### Missing index file

```text
Error: Missing index file sdb/parquet/items/byId/0.parquet. The index is not complete, or the app uses a version that was deleted.
```

ページを開いたあとにデプロイがあり、前のファイルが消えています。ページを読み込み直すと直ります。クラウドのストレージで `sdb versions prune` を使うときは、2 つ以上のバージョンを残してください。読み込み直しても起きるときは、アップロードされていないファイルがあります。

### incompatible index

インデックスと `sdb.generated.ts` が、別の設定で作られています。`npx sdb build` を実行し、インデックスとアプリを一緒に公開してください。

### id expects an integer

整数の列に、文字列などの違う型の値を渡しています。URL から取り出した値は文字列なので、`Number(id)` のように変換してから渡してください。

### Pass range to createClient

`sqlite()` や `nearest()` は、ファイルの一部だけを読みます。`createClient` に `files` を渡しているときは、一部を読む関数 `range` も渡してください。例は[オートコンプリート、SQL、ベクトル検索](more-searches.md#2-nodejs-から検索する)の `open.ts` にあります。`from` に URL を渡すときは、どちらも必要ありません。

### The query read more than 4194304 bytes

SQL の検索は、読む量が 4 MiB を超えると止まります。`sqlite()` の `indexes` に、`where` で使う列から始まるインデックスを追加してください。それでも足りないときは、検索の 3 つ目の引数に `{ maxReadBytes }` を渡して上限を増やします。

### contains requires at least 2 characters

`contains()` は 1 文字では検索できません。[チュートリアル](getting-started.md#6-検索ページを作る)のように 2 文字入力されるまで検索しないか、`prefix()` を使います。

## 行が検索結果に出ない

- `exact` は、データとまったく同じ値だけを見つけます。`lamp` と検索しても「Lamp」は見つかりません。区別しないで検索するには、`contains` か `prefix` を使い、設定に `normalize: []` を書かないでください。
- `where` の値が、データと同じか確認してください。データにない値を渡すと、エラーにならず、結果が空になります。
- 更新する前のデータが表示されるときは、ページを読み込み直してください。それでも変わらないときは、`manifest.json` に `Cache-Control: no-cache` が付いているか確認します。
- クラウドのストレージを使っていて、検索や列を変えたときは、アプリもデプロイしてください。デプロイするまで、アプリは前のインデックスを読みます。[検索や列を変えたとき](guide/deploy.md#検索や列を変えたとき)

必ず見つかってほしい行を [`check.expect`](guide/check.md) に書いておくと、見つからなくなったときにビルドが止まります。

## 検索が遅い、読む量が多い

次の順に確認してください。

1. `createClient` を 1 回だけ呼んでいるか。検索のたびに作ると、同じデータを何度も読みます。
2. `select` に、画面に出さない列が入っていないか。
3. いつも `where` で絞り込む列を、`filterBy` に書いているか。
4. 大きいテーブルで `query()` を使っていないか。`query()` はテーブル全体を読みます。検索する列が決まっているときは、`exact`、`prefix`、`contains` を使います。

`createClient` に `onRead` を渡すと、検索で読んだファイルとサイズを確認できます。[`sdb optimize`](guide/optimize.md) を使うと、速い設定を SDB に探させることもできます。

## 質問する

解決しないときは、エラーの文、SDB のバージョン、`sdb.config.ts` を書いて [Issue](https://github.com/udus122/static-db-builder/issues) を作ってください。
