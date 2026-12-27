---
description: SDB のエラーや、検索結果に行が出ないときの原因と直し方。
sidebar:
  order: 6
---

# 困ったとき

エラーの文でこのページの中を検索してください。ビルドに失敗しても、前のインデックスと `sdb.generated.ts` はそのまま残ります。

## sdb build のエラー

### The source no longer matches sdb.generated.ts

```text
Error: The source no longer matches src/sdb.generated.ts:
  items.id: integer() -> text()
```

列の型が変わりました。よくある原因は、数値の列に `A12` のような値が 1 つ混ざったことです。空の値が入ったときも、型が `text()` から `nullable(text())` に変わります。

- 値が間違っているときは、元データを直してビルドし直します。
- 正しい変更なら、`npx sdb build --update` を実行し、アプリの型を検査してから、新しいインデックスと一緒にアプリを公開します。

どんな値が入っても文字列のままにしたい列には、型を指定します。[列の型](reference/config.md#列の型)を参照してください。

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

設定に、テーブルに無い列の名前があります。`Found` の後ろにある名前を使います。列の名前は大文字と小文字を区別します。

### file size budget

```text
Error: file size budget: 1202 > destination.limits.maxFile=1000 bytes. Increase buckets or change the host.
```

インデックスのファイルの 1 つが、デプロイ先の上限より大きくなりました。`select` で返す列を減らすか、1 ファイル 1 GiB まで置ける[クラウドのストレージ](guide/deploy.md#クラウドのストレージに置く)にインデックスを置きます。

### invalid byte estimate or no partition budget

インデックスのファイルの数が、デプロイ先の `maxFiles` を超えます。アプリで使わない検索を消すか、ファイルの数に上限のない[クラウドのストレージ](guide/deploy.md#クラウドのストレージに置く)にインデックスを置きます。デプロイ先ごとの上限は[上限](reference/hosts.md#上限)にあります。

### needs a package

`pagefind()` や `sql()` のように、自分でインストールするパッケージを使う検索があります。エラーの文にあるコマンドを実行してください。

### メモリ不足

ビルドで DuckDB が使えるメモリは 2 GiB までです。大きいテーブルでは、`limits: { buildMemoryBytes: 8 * 1024 ** 3 }` のように `buildMemoryBytes` を増やします。

## アプリのエラー

これらのエラーの多くには `code` が付きます。文が変わっても `code` は変わりません。[エラー](reference/client.md#エラー)を参照してください。

### The content of … is not a file of the index

```text
The content of sdb/manifest.json is not a file of the index: Unexpected token '<', "<!doctype "... is not valid JSON. The server must answer with 404 when a file is not there, not with a page.
```

インデックスのほかのファイルでは、文の途中が `parquet file invalid (footer != PAR1)` になります。

サーバーが、インデックスのファイルの代わりに HTML のページを返しました。`manifest.json` の URL をブラウザで開くと、サーバーが何を返しているかを確認できます。

- シングルページアプリのサーバーは、存在しないパスに `index.html` を返します。インデックスのフォルダでは 404 を返すようにします。Vite の開発サーバーでは、`vite.config.ts` に `appType: "mpa"` を書きます。
- サイトがサブフォルダにあるときは、`from: "/<リポジトリ名>/"` のように URL に追加します。
- サーバーにファイルが無いときは、アプリをビルドする前に `sdb build` を実行し、アップロードするファイルに `public/sdb/` が入っているか確認します。

### missing index version

`from` の URL に `manifest.json` がありません。URL を確認してください。渡すのは `sdb/` の URL ではなく、`sdb/` が入っているフォルダの URL です。

### missing current/….json

このアプリの設定で作ったインデックスが、ストレージにありません。`from` の URL を、デプロイ先の `prefix` も含めて確認してください。URL が正しいときは、最後のデプロイの後に検索か列が変わっているので、`sdb deploy` を実行します。[検索や列を変えたとき](guide/deploy.md#検索や列を変えたとき)を参照してください。

### 403 sdb/manifest.json

数字は、デプロイ先が返した HTTP のステータスです。403 の原因の多くは、バケットが公開されていないことです。バケットの一覧を読む権限がないと、存在しないファイルに 403 を返すストレージもあります。

### Failed to fetch

ブラウザがリクエストを止めたか、接続できませんでした。インデックスが別のドメインにあるときは、ストレージの CORS の設定で `GET` と `Range` ヘッダーを許可します。[クラウドのストレージに置く](guide/deploy.md#クラウドのストレージに置く)を参照してください。

### Missing index file

```text
Error: Missing index file sdb/parquet/items/byId/0.parquet. The index is not complete, or the app uses a version that was deleted.
```

デプロイの前にクライアントを作ったので、そのクライアントが読むファイルがもうありません。ページを読み込み直すなどして、クライアントを作り直します。クラウドのストレージで `sdb versions prune` を実行するときは、2 つ以上のバージョンを残します。新しいクライアントでも起きるときは、アップロードされていないファイルがあります。

### incompatible index

インデックスと `sdb.generated.ts` が、別の設定から作られています。`npx sdb build` を実行し、インデックスとアプリを一緒に公開します。

### id expects an integer

アプリが型の違う値を渡しています。たとえば、整数の列に、URL から取り出した文字列 `"123"` を渡した場合です。`Number(id)` のように、先に変換してください。このエラーの `code` は `SDB_INVALID_ARGUMENT` です。[エラー](reference/client.md#エラー)を参照してください。

### Pass range to createClient

`sqlite()` や `nearest()` のように、ファイルの一部を読む検索が設定にあります。`files` を自分で書いている場合は `range` も書きます。`createClient(search, { from: url })` と書くときは、どちらも要りません。[アプリから読む](reference/client.md)を参照してください。

### The query read more than 4194304 bytes

SQL は、読む量が 4 MiB を超えると止まります。多くの場合、`sqlite()` の `indexes` に、条件の列から始まるインデックスがありません。`indexes` に追加します。それだけ読む必要がある SQL では、3 つ目の引数に `{ maxReadBytes }` を渡します。

### contains requires at least 2 characters

`contains()` は 1 文字では検索できません。[チュートリアル](getting-started.md#6-検索ページを作る)のように 2 文字入力されるまで検索しないか、`prefix()` を使います。

## 行が検索結果に出ない

- `exact` は、データに書かれている値とまったく同じ値だけを見つけます。`exact("title")` に `lamp` を渡しても「Lamp」は見つかりません。`contains` と `prefix` は、設定に `normalize: []` が無ければ、大文字と小文字を区別しません。
- `where` には、データにある値と同じ値を渡します。存在しない値を渡すと、エラーにならず空の結果が返ります。
- ページに前のデータが表示されるときは、ページを読み込み直します。クライアントは、開いたときのバージョンを読み続けます。それでも変わらないときは、`manifest.json` が `Cache-Control: no-cache` で配信されているか確認します。
- クラウドのストレージを使う場合、検索や列を変えても、公開済みのアプリは、そのアプリ用に作られた前のインデックスを読み続けます。[検索や列を変えたとき](guide/deploy.md#検索や列を変えたとき)を参照してください。

必ず出てほしい行を [`check.expect`](guide/check.md) に書いておくと、行が出なくなったときにビルドが止まります。

## 検索が遅い、読む量が多い

`createClient` に `onRead` を渡すと、検索が読んだファイルとそのサイズが分かります。

- 表示する列だけを `select` で返します。
- いつも絞り込む列は `filterBy` に書きます。
- `query()` は、最初の呼び出しでテーブル全体を読みます。検索する列が決まっているときは、`exact`、`prefix`、`contains` を使います。
- クライアントは 1 回だけ作り、使い続けます。クライアントは、マニフェスト、`contains` の語の一覧、`query()` と `all()` のテーブルを保持します。

[`sdb optimize`](guide/optimize.md) を使うと、別の設定を自分のデータで試して比較できます。

## 質問する

ここに無いエラーは、エラーの文、SDB のバージョン、`sdb.config.ts` を書いて [Issue](https://github.com/queria-io/static-db-builder/issues) を作ってください。
