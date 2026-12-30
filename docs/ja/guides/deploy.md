---
description: インデックスをサイトやクラウドストレージに公開し、データの独立更新や過去バージョンへのロールバックを行う方法。
sidebar:
  order: 11
---

# デプロイとロールバック

インデックスを公開する方法は大きく 2 つあります。

| 方法 | 向いているケース | 公開手順 |
|---|---|---|
| [アプリと一緒にデプロイする](#アプリと一緒にデプロイする) | 最初に試す場合、インデックスが小さい場合 | `sdb build` のあとアプリをデプロイする |
| [クラウドストレージに置く](#クラウドストレージに置く) | データだけを更新したい場合、ロールバックが必要な場合、インデックスが大きい場合 | `sdb deploy` を実行する |

[自分のサーバーのフォルダ](#自分のサーバーに置く)にも `sdb deploy` で公開できます。

## アプリと一緒にデプロイする

`sdb build` はサイトの公開フォルダ（既定では `public/sdb/`）にインデックスを出力します。そのままアプリをデプロイするとインデックスも一緒に公開されます。公開したインデックスファイルは、サイトにアクセスできる誰でもダウンロード可能です。

キャッシュヘッダーを設定できる配信先では、`manifest.json` に `Cache-Control: no-cache` を設定してください。ブラウザが毎回新しいインデックスの有無を確認するようになります。その他のファイルは内容が変わらないため、長期キャッシュできます。

デプロイ前から開かれているページは以前のインデックスを読み続けます。新しいデプロイで古いファイルが削除されると検索がエラーになるため、ページを再読み込みするよう案内してください。

### サブパス配下での公開

`https://<ユーザー名>.github.io/<リポジトリ名>/` のようにサブパス配下で公開する場合は、クライアントとビルドの両方にベースパスを設定します。

- クライアントでは Vite のベース URL を渡します: `createClient(search, { from: import.meta.env.BASE_URL })`
- ビルド時に `--base` を指定します: `vite build --base=/<リポジトリ名>/`

## クラウドストレージに置く

クラウドストレージに公開するには、`sdb.config.ts` の `host` にストレージを指定します。Amazon S3 の例は次のとおりです。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { exact } from "static-db-builder/engine/parquet"
import { s3 } from "static-db-builder/host/s3"

export default {
  source: csv("./items.csv"),
  indexes: { items: { byId: exact("id") } },
  host: s3({ region: "ap-northeast-1", bucket: "my-data" }),
}
```

Google Cloud Storage、Cloudflare R2、その他 S3 互換サービスの設定方法は[クラウドストレージ](../reference/hosts.md#クラウドストレージ)を参照してください。

### 1. バケットと認証情報を用意する

バケットをあらかじめ作成し、認証情報は `AWS_ACCESS_KEY_ID` や `AWS_SECRET_ACCESS_KEY` などの環境変数で渡してください。設定ファイルには認証情報を記述しないでください。各クラウドの CLI でログイン済みの場合は、次のコマンドで一時的な認証情報を設定できます。

```sh
# AWS
eval "$(aws configure export-credentials --format env)"

# Google Cloud
export GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)"
```

デプロイ用の認証情報には次の権限を付与します。

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::my-data" },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::my-data/*"
    }
  ]
}
```

`s3:DeleteObject` は古いバージョンを削除する `sdb versions prune` でのみ使用します。読み取り専用のアプリに必要なのは `s3:GetObject` と `s3:ListBucket` のみです。Cloud Run ジョブや Amazon ECS などの環境では[実行環境の権限](../reference/hosts.md#認証情報)が自動的に使われるため、環境変数は不要です。

### 2. デプロイする

```sh
npx sdb deploy
```

`sdb deploy` は次の 4 ステップを順番に実行します。途中で失敗しても公開中のバージョンは変わりません。

1. インデックスをビルドする
2. ストレージにアップロードする
3. アップロードしたファイルに対して [`check`](check.md) のテストを実行する
4. 公開中のバージョンを新しいバージョンへ切り替える

### 3. アプリから読む

ブラウザから直接検索する場合は、バケット（または前段の CDN）を公開設定にし、その URL を `from` に渡します。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { from: "https://data.example.com/" })
```

ページとバケットのオリジンが異なる場合は、バケットの CORS 設定で `GET` メソッドと `Range` ヘッダーを許可してください。

バケットを非公開のまま運用する場合は、[Cloudflare Workers](../reference/client.md#cloudflare-workers-で-r2-から読む) や [AWS Lambda・Cloud Run](apps.md#aws-lambda-と-cloud-run-の検索-api) の検索 API 経由で読み込んでください。

### その他の設定

- **1 つのバケットに複数インデックスを配置**: `host` に `prefix: "items/"` のようにプレフィックスを指定し、`from` の URL 末尾にも同じプレフィックスを付けます。
- **CDN のキャッシュ設定**: オリジンの `Cache-Control` ヘッダーに従うよう設定してください。`current/` 配下には `no-cache`、その他のファイルには 1 年間のキャッシュが付与されるため、バージョン切り替え時にキャッシュパージは不要です。
- **ローカルの一時ディレクトリ**: アップロード前に `.sdb/build` へビルド結果を出力します。`.sdb/` を `.gitignore` に追加してください。

## 自分のサーバーに置く

nginx などの Web サーバーで公開しているディレクトリにデプロイする場合は、`local()` に `versioned: true` を指定します。

```ts
import { local } from "static-db-builder/host/local"

host: local("/srv/sdb", { versioned: true })
```

`sdb deploy` はこのディレクトリにバージョン付きファイルを書き出し、公開バージョンを切り替えます。アプリの `from` には公開 URL を指定し、サーバー側でキャッシュとドットファイルのアクセス制限を設定してください。

```nginx
location /sdb/ {
  alias /srv/sdb/;
  add_header Cache-Control "public, max-age=31536000, immutable";
}
location /sdb/current/ {
  alias /srv/sdb/current/;
  add_header Cache-Control "no-cache";
}
location ~ /\. {
  deny all;
}
```

- **一時ファイル（ドットファイル）**: `.` で始まるファイルは書き込み処理中の一時ファイルです。上記のように外部からのアクセスを拒否してください。
- **別マシンでのビルド**: ビルド用マシンのローカルディレクトリへ `sdb deploy` を実行し、`builds/`、`versions/`、`current/` の順に `rsync` などで転送してください。`current/` を先に送ると、未転送のファイルをクライアントが読み込もうとして失敗します。
- **自前の S3 互換ストレージ**: `s3()` の `endpoint` オプションにストレージの URL を指定します。

## ロールバック

`sdb deploy` を実行するたびに新しいバージョンが作成され、過去のバージョンも保持されます。誤ったデータを公開してしまった場合は、すぐに前のバージョンへ戻せます。

```sh
npx sdb versions list
npx sdb versions deploy <id>
```

`sdb versions list` はアップロード済みのバージョンを新しい順に表示します。戻したいバージョンの ID（例: `327de512-dd37`）を選び、`sdb versions deploy <id>` で公開バージョンを切り替えます。

ロールバック後、次の `sdb deploy` が走るとその時点の元データが再び公開されてしまいます。元データを修正するまで[定期更新](schedule.md)を一時停止してください。

## アップロードと切り替えを分ける

公開前に新しいバージョンを検証したい場合は、`sdb versions upload` でアップロードのみを行い、確認後に `sdb versions deploy <id>` で切り替えます。

| コマンド | 動作 |
|---|---|
| `sdb deploy` | ビルド・アップロード・検証・切り替えを一括実行 |
| `sdb versions upload` | 切り替えの手前まで実行 |
| `sdb versions deploy <id>` | アップロード済みバージョンへ切り替え |
| `sdb versions list` | バージョン一覧を新しい順に表示 |
| `sdb versions compare <id> [<id>]` | 使用中バージョンと別バージョン、または指定した 2 バージョンの検索結果を比較（[`check.compare`](check.md#使用中のバージョンと比較する) が必要） |
| `sdb versions prune --keep <数>` | 古いバージョンを削除 |

- アップロードが途中で中断した場合は、同じコマンドを再実行すると未送信ファイルのみ再開されます。
- ビルド中に別のデプロイがバージョンを切り替えていた場合、上書きを防ぐため切り替えを行わずに停止します。
- `check.compare` のしきい値を超える差分が検出された場合、アップロードのみ行い切り替えずに終了します。詳しくは[使用中のバージョンと比較する](check.md#使用中のバージョンと比較する)を参照してください。

### 古いバージョンを削除する

`sdb deploy` は過去のバージョンを自動削除しません。デプロイ後に `sdb versions prune --keep 3` を実行すると、新しい 3 バージョンと現在使用中のバージョンを残してそれ以外を削除します。

- **最低 2 バージョンは残す**: 起動済みのアプリはクライアント初期化時点のバージョンを読み続けます。使用中のファイルが消えると開いているページで検索エラーが発生します。
- **「新しい順」はアップロード時刻基準**: ロールバック直後や未公開バージョンを連続アップロードしたあとは、残したいバージョンが対象に含まれているか `sdb versions list` で確認してください。
- **同時実行を避ける**: `sdb deploy` や他の `sdb versions` コマンドと同時に実行しないでください。
- **途中中断からの再開**: 削除が途中で止まった場合は、同じコマンドを再実行して残りを削除してください。

## 検索や列を変えたとき

データのみを更新した場合は `sdb deploy` だけで公開中のアプリに反映されます。検索設定や列の型を変更した場合は、アプリのデプロイも必要です。

| 変更内容 | 必要な手順 |
|---|---|
| データのみ | `sdb deploy` |
| 検索設定・列の型 | `sdb build` → `sdb deploy` → アプリのデプロイ |

先に `sdb build` を実行すると、新しいスキーマと検索コントラクトを反映した `sdb.generated.ts` が再生成されます。続く `sdb deploy` は新しいコントラクト側へインデックスを公開しつつ、旧コントラクトの参照先はそのまま維持します。そのため、新しいアプリをデプロイするまで公開中のアプリは以前のインデックスを問題なく読み続けられます。

- アプリは速やかにデプロイしてください。デプロイが完了するまで、公開中のアプリには新しいデータが反映されません。
- SDB 本体のアップデートによってアプリのデプロイが必要になる場合もあります。その際は CLI から案内が表示されます。
- `sdb versions prune --keep 3` はスキーマ・検索コントラクトごとに 3 バージョンを保持します。変更前と変更後でそれぞれ 3 バージョン残るため、公開中のアプリが参照しているバージョンが誤って削除されることはありません。
