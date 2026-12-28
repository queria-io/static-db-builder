---
description: インデックスを置く場所のプラグインと、それぞれの上限。
sidebar:
  order: 5
---

# デプロイ先

設定の `host` に、インデックスを置く場所を書きます。SDB は、その場所のファイル数やサイズの上限に収まるように、ファイルを分けます。

| 置く場所 | 書き方 | 公開する方法 |
|---|---|---|
| アプリの公開フォルダ（GitHub Pages など） | `local("./public/sdb")`（既定） | アプリと一緒にデプロイする |
| Cloudflare Workers の静的アセット | `workersAssets({ directory: "./public/sdb" })` | アプリと一緒にデプロイする |
| サーバーのフォルダ | `local("/srv/sdb", { versioned: true })` | `sdb deploy` |
| クラウドのストレージ | `s3()`、`gcs()`、`r2()` | `sdb deploy` |

## クラウドのストレージ

| サービス | 書き方 | 環境変数 |
|---|---|---|
| Amazon S3 | `static-db-builder/host/s3` の `s3({ region, bucket })` | `AWS_ACCESS_KEY_ID`、`AWS_SECRET_ACCESS_KEY`、`AWS_SESSION_TOKEN`（一時的な認証情報の場合） |
| Google Cloud Storage | `static-db-builder/host/gcs` の `gcs({ bucket })` | `GOOGLE_OAUTH_ACCESS_TOKEN` |
| Cloudflare R2 | `static-db-builder/host/r2` の `r2({ accountId, bucket })` | `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY` |
| S3 と同じ API を持つサービス | `s3({ endpoint, region, bucket })`。`If-Match` と `If-None-Match` を付けた書き込みに対応しているサービスで使える | S3 と同じ |

これらの関数には、次の項目も指定できます。

| 項目 | 関数 | 内容 |
|---|---|---|
| `prefix` | すべて | バケットの中のフォルダ。`"items/"` のように `/` で終える。省略すると、バケットの直下に置く |
| `endpoint` | `s3()`、`gcs()` | ストレージの API の URL。同じ API を持つほかのサービスや、エミュレーターなどを使うときに書く。省略すると、サービスの公開の URL を使う |
| `jurisdiction` | `r2()` | データの管轄区域を指定して作ったバケットのときに、`"eu"` か `"fedramp"` を書く |

準備と使い方は[デプロイとロールバック](../guides/deploy.md)にあります。

### 認証情報

`sdb deploy`、`sdb versions` と、[サーバーでクラウドのストレージから読むアプリ](client.md#サーバーでクラウドのストレージから読む)は、上の表の環境変数を使います。環境変数がないときは、次の環境では、その環境に付いている権限を使います。期限が切れる前に、SDB が更新します。

| 関数 | 環境 | 使う権限 |
|---|---|---|
| `s3()` | Amazon ECS と、Pod Identity を使う Amazon EKS | タスクや Pod のロール |
| `gcs()` | Cloud Run など、メタデータサーバーがある Google Cloud の環境 | サービスアカウント |

AWS Lambda では、実行ロールの環境変数が自動で設定されるので、準備は必要ありません。

`s3()` は、Amazon EC2 のインスタンスプロファイル、Amazon EKS のサービスアカウント用の IAM ロール、`~/.aws` のプロファイルを読みません。これらの環境では、[クラウドのストレージに置く](../guides/deploy.md#クラウドのストレージに置く)のように環境変数を設定します。環境変数に入れた一時的な認証情報は、SDB が更新しないので、期限が切れる前に設定し直してください。

## 上限

| 内容 | 項目 | `local()` | `workersAssets()` | `s3()`、`gcs()`、`r2()`、`versioned: true` の `local()` |
| --- | --- | --- | --- | --- |
| インデックスを公開する方法 | `delivery` | `"bundled"`（アプリと一緒に） | `"bundled"` | `"versioned"`（アプリとは別に。使用中のバージョンを切り替えられる） |
| ファイルの数の上限 | `maxFiles` | 95,000 | 100,000。このうち 5,000（`reserveFiles`）は、アプリのほかのファイルのために残す | `null`（上限なし） |
| 1 ファイルのサイズの上限 | `maxFile` | 25 MiB | 25 MiB | 1 GiB |
| ファイルの一部だけを読めるか | `range` | `false` | `false` | `true` |

- `local()` の上限は、Cloudflare Workers の静的アセットに合わせています。使うサービスの上限がもっと低いときは、`{ ...local(), maxFiles: 10_000 }` のように書き換えてください。
- GitHub Pages のように、ファイルの一部を返せる静的ホスティングでは、`{ ...local(), range: true }` と書けます。`sqlite()` や `nearest()` などの検索を使えるようになります。
- `static-db-builder/host/object-storage` の `objectStorage()` は、ファイルを自分でアップロードするときに使います。`maxFile` は 5 TiB − 5 GiB で、ほかは `s3()` などと同じです。`sdb deploy` では使えません。
- 上の値は、[Workers の上限](https://developers.cloudflare.com/workers/platform/limits/)、[静的アセットの制約](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)、[R2 の上限](https://developers.cloudflare.com/r2/platform/limits/)をもとにしています。契約やアップロードの方法によって上限が低いときは、`{ ...objectStorage(), maxFile: 100 * 1024 ** 2 }` のように書き換えてください。
- `maxFiles` は、1 つのバージョンのファイルの数です。前のバージョンを含めた合計は、SDB では確認しません。

表にない場所に置くには、[デプロイ先のプラグイン](plugins.md#デプロイ先のプラグイン)を作ります。[コードで列を宣言する](internals.md#コードで列を宣言する)ときは、`host` と同じ値を `destination.host` に書きます。
