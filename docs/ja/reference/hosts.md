---
description: インデックスを置く場所のプラグインと、それぞれの上限。
sidebar:
  order: 5
---

# デプロイ先

`host` には、ファイルを置く場所のプラグインを書きます。SDB は、デプロイ先の上限に合わせてファイルを分けます。

| デプロイ先 | プラグイン | 公開のしかた |
|---|---|---|
| アプリの公開フォルダ（GitHub Pages など） | `local("./public/sdb")`（既定） | アプリと一緒にデプロイする |
| Cloudflare Workers の静的アセット | `workersAssets({ directory: "./public/sdb" })` | アプリと一緒にデプロイする |
| サーバーのフォルダ | `local("/srv/sdb", { versioned: true })` | `sdb deploy` |
| クラウドのストレージ | `s3()`、`gcs()`、`azureBlob()`、`r2()` | `sdb deploy` |

## クラウドのストレージ

| 配信先 | 書き方 | 環境変数 |
|---|---|---|
| Amazon S3 | `static-db-builder/host/s3` の `s3({ region, bucket })` | `AWS_ACCESS_KEY_ID`、`AWS_SECRET_ACCESS_KEY`、`AWS_SESSION_TOKEN`（一時的な認証情報の場合） |
| Google Cloud Storage | `static-db-builder/host/gcs` の `gcs({ bucket })` | `GOOGLE_OAUTH_ACCESS_TOKEN` |
| Azure Blob Storage | `static-db-builder/host/azure-blob` の `azureBlob({ account, container })` | `AZURE_STORAGE_SAS_TOKEN` |
| Cloudflare R2 | `static-db-builder/host/r2` の `r2({ accountId, bucket })` | `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY` |
| S3 と同じ API を持つサービス | `s3({ endpoint, region, bucket })`。`If-Match` と `If-None-Match` を付けた書き込みに対応している必要がある | S3 と同じ |

これらの関数には、次の項目も指定できます。

| 項目 | 関数 | 内容 |
|---|---|---|
| `prefix` | すべて | バケットやコンテナの中のフォルダ。`"items/"` のように `/` で終える。既定は一番上の階層 |
| `endpoint` | `s3()`、`gcs()`、`azureBlob()` | ストレージの API の URL。同じ API を持つサービス、エミュレーター、プライベートエンドポイントを使うときに指定する。既定は各サービスの公開エンドポイント |
| `jurisdiction` | `r2()` | 管轄区域を指定して作ったバケットで、`"eu"` か `"fedramp"` を指定する |

準備と使い方は[デプロイして切り替える](../guide/deploy.md)にあります。

### 認証情報

`sdb deploy`、`sdb versions`、[`hostFiles`](client.md#サーバーでクラウドのストレージから読む) は、上の表の環境変数を使います。設定されていないときは、実行している環境の権限を使い、期限が切れる前に更新します。

| 関数 | 環境 | 使う権限 |
|---|---|---|
| `s3()` | Amazon ECS と、Pod Identity を使う Amazon EKS | タスクや Pod のロール。AWS Lambda では、実行ロールの環境変数が設定されている |
| `gcs()` | Cloud Run など、メタデータサーバーがある Google Cloud の環境 | サービスアカウント |
| `azureBlob()` | Azure Functions、App Service、Container Apps | マネージド ID。ユーザー割り当ての ID は `AZURE_CLIENT_ID` で選ぶ |

## 上限

| 項目 | `local()` | `workersAssets()` | `objectStorage()` |
| --- | --- | --- | --- |
| `delivery` | `"bundled"`（アプリと一緒にデプロイする） | `"bundled"` | `"versioned"`（使用中のバージョンを切り替えられる） |
| `maxFiles` | 95,000 | 100,000。このうち 5,000 を `reserveFiles` でほかのファイルに残す | `null`（上限なし） |
| `maxFile` | 25 MiB | 25 MiB | 5 TiB − 5 GiB |
| `range` | `false` | `false` | `true` |

- `s3()`、`gcs()`、`azureBlob()`、`r2()` の上限は `objectStorage()` と同じですが、`maxFile` だけは 1 GiB です。
- `local()` に `versioned: true` を付けると、`delivery` は `"versioned"`、`maxFiles` は `null`、`maxFile` は 1 GiB、`range` は `true` になります。
- 付けない場合の `local()` の上限は、Cloudflare Workers の静的アセットに合わせています。ほかの静的ホスティングで上限が低い場合は、`{ ...local(), maxFiles: 10_000 }` のように上書きしてください。
- `static-db-builder/host/object-storage` の `objectStorage()` は、オブジェクトストレージの上限と性質だけを表します。アップロードはできないので、`sdb deploy` では使えません。
- 既定値の根拠は、[Workers の上限](https://developers.cloudflare.com/workers/platform/limits/)、[静的アセットの制約](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)、[R2 の上限](https://developers.cloudflare.com/r2/platform/limits/)です。契約やアップロードの方法によって上限が低い場合は、`{ ...objectStorage(), maxFile: 100 * 1024 ** 2 }` のように上書きしてください。
- `maxFiles` は 1 つのバージョンの上限です。前のバージョンを含めた合計は、デプロイ先の側で管理してください。

適用した上限は、ビルド結果の `limits` に入ります。

列をコードで宣言する場合は、`destination.host` に同じ値を書きます。ほかのデプロイ先を使う場合は、[デプロイ先のプラグイン](plugins.md#デプロイ先のプラグイン)を参照してください。
