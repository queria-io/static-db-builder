---
description: インデックスのデプロイ先ホストプラグイン、認証情報、上限設定のリファレンス。
sidebar:
  order: 5
---

# デプロイ先

`sdb.config.ts` の `host` でインデックスの配信先を指定します。SDB はその配信先のファイル数やファイルサイズの上限に収まるようにインデックスを分割します。

| 配信先 | 書き方 | 公開方法 |
|---|---|---|
| アプリの公開フォルダ（GitHub Pages など） | `local("./public/sdb")`（既定値） | アプリと一緒にデプロイ |
| Cloudflare Workers 静的アセット | `workersAssets({ directory: "./public/sdb" })` | アプリと一緒にデプロイ |
| サーバー上のディレクトリ | `local("/srv/sdb", { versioned: true })` | `sdb deploy` |
| クラウドストレージ | `s3()`、`gcs()`、`r2()` | `sdb deploy` |

## クラウドストレージ

| サービス | 関数 | 環境変数 |
|---|---|---|
| Amazon S3 | `static-db-builder/host/s3` の `s3({ region, bucket })` | `AWS_ACCESS_KEY_ID`、`AWS_SECRET_ACCESS_KEY`、`AWS_SESSION_TOKEN`（一時認証情報の場合） |
| Google Cloud Storage | `static-db-builder/host/gcs` の `gcs({ bucket })` | `GOOGLE_OAUTH_ACCESS_TOKEN` |
| Cloudflare R2 | `static-db-builder/host/r2` の `r2({ accountId, bucket })` | `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY` |
| S3 互換サービス | `s3({ endpoint, region, bucket })`（`If-Match` / `If-None-Match` による条件付き書き込み対応が必要） | S3 と同じ |

クラウドストレージ向けの追加オプション:

| オプション | 対象関数 | 説明 |
|---|---|---|
| `prefix` | すべて | バケット内のプレフィックス（`"items/"` のように `/` で終える）。省略時はバケット直下 |
| `endpoint` | `s3()`、`gcs()` | 互換サービスやローカルエミュレーター向けの API エンドポイント URL。省略時は各サービスの公開エンドポイント |
| `jurisdiction` | `r2()` | データ管轄区域を指定して作成した R2 バケット向けの管轄指定（`"eu"` または `"fedramp"`） |

準備とデプロイ手順は[デプロイとロールバック](../guides/deploy.md)を参照してください。

### 認証情報

`sdb deploy`、`sdb versions`、および[サーバーでクラウドストレージから読むアプリ](client.md#サーバーでクラウドストレージから読む)は上記の環境変数を使用します。環境変数が未設定の場合、以下の環境ではプラットフォームに関連付けられた権限を自動で取得・更新します。

| 関数 | 環境 | 使用する権限 |
|---|---|---|
| `s3()` | Amazon ECS、および Pod Identity を有効にした Amazon EKS | タスクロールまたは Pod ロール |
| `gcs()` | Cloud Run などメタデータサーバーがある Google Cloud 環境 | サービスアカウント |

AWS Lambda では実行ロールの環境変数が自動注入されるため追加設定は不要です。

`s3()` は EC2 インスタンスプロファイル、EKS の IRSA（サービスアカウント用 IAM ロール）、`~/.aws` プロファイルを読み込みません。これらの環境では[クラウドストレージに置く](../guides/deploy.md#クラウドストレージに置く)のとおり環境変数を設定してください。環境変数で渡した一時認証情報は SDB では自動更新されないため、期限前に更新してください。

## 上限

| 項目 | 説明 | `local()` | `workersAssets()` | `s3()`、`gcs()`、`r2()`、`versioned: true` の `local()` |
|---|---|---|---|---|
| `delivery` | 公開方式 | `"bundled"`（アプリ同梱） | `"bundled"` | `"versioned"`（独立バージョン管理・即時切替） |
| `maxFiles` | 1 バージョンあたりの最大ファイル数 | `95_000` | `100_000`（うち `5_000` を `reserveFiles` としてアプリの他ファイル用に予約） | `null`（上限なし） |
| `maxFile` | 1 ファイルの最大サイズ | `25 MiB` | `25 MiB` | `1 GiB` |
| `range` | HTTP Range リクエスト対応 | `false` | `false` | `true` |

- `local()` の上限は Cloudflare Workers 静的アセットに合わせています。上限がより厳しい配信先では `{ ...local(), maxFiles: 10_000 }` のように上書きしてください。
- GitHub Pages のような HTTP Range リクエスト対応の静的ホスティングでは、`{ ...local(), range: true }` と指定すると `sqlite()`、`sstable`、`nearest()` などが利用できます。
- `s3()`、`gcs()`、`r2()` の `maxFile` は、`sdb deploy` が単一リクエストでアップロードするため `1 GiB` になっています。マルチパートアップロードなどで手動アップロードする場合は `static-db-builder/host/object-storage` の `objectStorage()` を使います（`maxFile` は `5 TiB − 5 GiB`、それ以外は `s3()` と同じ。`sdb deploy` は非対応）。
- 既定値は [Workers の上限](https://developers.cloudflare.com/workers/platform/limits/)、[静的アセットの制約](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)、[R2 の上限](https://developers.cloudflare.com/r2/platform/limits/)に基づきます。契約プランやアップロード手段の上限が低い場合は `{ ...objectStorage(), maxFile: 100 * 1024 ** 2 }` のように上書きしてください。
- `maxFiles` は 1 バージョンあたりの上限であり、古いバージョンのファイル数は含みません。

上記以外のストレージを使うには[デプロイ先のプラグイン](plugins.md#デプロイ先のプラグイン)を作成します。[コードで列を宣言する](internals.md#コードで列を宣言する)場合は `destination.host` に同じ値を渡します。
