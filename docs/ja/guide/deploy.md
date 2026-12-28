---
description: インデックスをサイトやクラウドのストレージに公開し、データを更新したり、前のバージョンに戻したりする方法。
sidebar:
  order: 7
---

# デプロイして切り替える

インデックスを公開する方法は 2 つあります。

| 方法 | 向いている場合 | 公開のしかた |
|---|---|---|
| [アプリと一緒に置く](#アプリと一緒にデプロイする) | 最初に試すとき。インデックスが小さいとき | `sdb build` のあとに、アプリをデプロイする |
| [クラウドのストレージに置く](#クラウドのストレージに置く) | データだけを更新したいとき。前のバージョンに戻したいとき。インデックスが大きいとき | `sdb deploy` を実行する |

[自分のサーバーのフォルダ](#自分のサーバーに置く)にも、`sdb deploy` で公開できます。

## アプリと一緒にデプロイする

`sdb build` は、サイトの公開フォルダにインデックスを書きます。そのままアプリをデプロイすると、インデックスも公開されます。

キャッシュを設定できるサーバーでは、`manifest.json` に `Cache-Control: no-cache` を付けてください。ブラウザが、新しいインデックスがあるかを毎回確認するようになります。ほかのファイルは内容が変わらないので、長くキャッシュできます。

デプロイの前から開いているページは、前のインデックスを読もうとします。前のファイルが消えていると検索がエラーになるので、ページを読み込み直すように案内してください。

## クラウドのストレージに置く

Amazon S3 に置く例です。`sdb.config.ts` の `host` に、バケットを書きます。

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

Google Cloud Storage、Cloudflare R2、S3 と同じ API を持つサービスの書き方は、[クラウドのストレージ](../reference/hosts.md#クラウドのストレージ)にあります。

### 1. バケットと認証情報を用意する

バケットは、先に作っておきます。認証情報は、環境変数の `AWS_ACCESS_KEY_ID` と `AWS_SECRET_ACCESS_KEY` に入れます。設定ファイルには書かないでください。各クラウドの CLI でログインしている場合は、次のコマンドで一時的な認証情報を設定できます。

```sh
# AWS
eval "$(aws configure export-credentials --format env)"

# Google Cloud
export GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)"
```

認証情報には、次の権限が必要です。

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

`s3:DeleteObject` は、古いバージョンを消す `sdb versions prune` で使います。検索するだけのアプリに必要なのは、`s3:GetObject` と `s3:ListBucket` です。Cloud Run ジョブや Amazon ECS などで実行するときは、[その環境の権限](../reference/hosts.md#認証情報)を使うので、環境変数は必要ありません。

### 2. デプロイする

```sh
npx sdb deploy
```

`sdb deploy` は、次の順に実行します。途中で失敗したときは、公開中のデータは変わりません。

1. インデックスを作る
2. ストレージにアップロードする
3. アップロードしたファイルで、[`check`](check.md) に書いた検索を実行する
4. 新しいバージョンに切り替える

### 3. アプリから読む

ブラウザから読めるように、バケットを公開します。バケットの URL を `from` に渡します。CDN を使うときは、CDN の URL を渡します。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { from: "https://data.example.com/" })
```

ページとバケットのドメインが違うときは、バケットの CORS の設定で、`GET` と `Range` ヘッダーを許可してください。

バケットを公開せずに、[Cloudflare Workers](../reference/client.md#cloudflare-workers-で-r2-から読む) や [AWS Lambda、Cloud Run](apps.md#aws-lambda-と-cloud-run-の検索-api) の API から読むこともできます。

### そのほかの設定

- 1 つのバケットに複数のインデックスを置くときは、`host` に `prefix: "items/"` のようにフォルダを指定します。`from` の URL の後ろにも `items/` を付けます。
- CDN は、ファイルに付いている `Cache-Control` に従うように設定してください。切り替えのたびにキャッシュを消す必要はありません。`current/` のファイルには `no-cache`、ほかのファイルには 1 年間のキャッシュが付いています。
- R2 で管轄区域を指定したバケットでは、`jurisdiction: "eu"` のように書きます。
- 1 つのファイルの上限は 1 GiB です。
- アップロードの前に、手元の `.sdb/build` にインデックスを書きます。`.gitignore` に `.sdb/` を追加してください。

## 自分のサーバーに置く

nginx などで公開しているフォルダに置くときは、`local()` に `versioned: true` を付けます。

```ts
import { local } from "static-db-builder/host/local"

host: local("/srv/sdb", { versioned: true })
```

`sdb deploy` は、このフォルダにファイルを書き、新しいバージョンに切り替えます。アプリの `from` には、このフォルダを公開した URL を渡します。サーバーでは、キャッシュを次のように設定します。

```nginx
location /sdb/ {
  alias /srv/sdb/;
  add_header Cache-Control "public, max-age=31536000, immutable";
}
location /sdb/current/ {
  alias /srv/sdb/current/;
  add_header Cache-Control "no-cache";
}
```

- 名前が `.` で始まるファイルは、書き込みの途中で使うものです。公開しないでください。
- 別のマシンでビルドするときは、手元のフォルダに `sdb deploy` してから、rsync などで `builds/`、`versions/`、`current/` の順に送ります。`current/` を先に送ると、アプリがまだ届いていないファイルを読もうとします。
- S3 と同じ API を持つストレージを自分で動かしているときは、`s3()` の `endpoint` にその URL を書きます。

## アップロードと切り替えを分ける

`sdb deploy` のたびに、新しいバージョンが作られます。前のバージョンも残っているので、間違ったデータを公開したときは戻せます。

```sh
npx sdb versions list
npx sdb versions deploy <id>
```

1 行目のコマンドは、公開したことのあるバージョンの一覧を、新しい順に表示します。`327de512-dd37` のような ID を選び、2 行目のコマンドで切り替えます。

前のバージョンに戻しても、次の `sdb deploy` では、その時点のデータが公開されます。データを直すまで、定期的なデプロイは止めてください。

| コマンド | 動作 |
|---|---|
| `sdb deploy` | インデックスを作り、アップロードし、確認して、切り替える |
| `sdb versions upload` | 切り替えの手前まで実行する |
| `sdb versions deploy <id>` | アップロード済みのバージョンに切り替える |
| `sdb versions list` | バージョンの一覧を表示する |
| `sdb versions compare <id> [<id>]` | 使用中のバージョンとほかのバージョン、または 2 つのバージョンの検索結果を比較する。[`check.compare`](check.md#使用中のバージョンと比較する) が必要 |
| `sdb versions prune --keep <数>` | 古いバージョンを消す |

- アップロードが途中で失敗したときは、同じコマンドをもう一度実行すると、残りのファイルだけを送ります。
- ビルドしている間に別のデプロイが切り替えていたときは、切り替えずに止まります。
- `check.compare` を書いていると、公開中のデータとの違いが大きいときに、切り替えずに止まります。[使用中のバージョンと比較する](check.md#使用中のバージョンと比較する)

### 古いバージョンを消す

`sdb deploy` は、古いバージョンを消しません。デプロイのあとに `sdb versions prune --keep 3` を実行すると、新しい 3 つと使用中のバージョンを残して、ほかを消します。

- 2 つ以上を残してください。アプリは、クライアントを作ったときのバージョンを読み続けます。そのファイルを消すと、動いているアプリの検索がエラーになります。
- 新しさは、アップロードした時刻で決まります。前のバージョンに戻していたときや、切り替えずに何度もアップロードしたときは、直前まで使っていたバージョンが残るかを `sdb versions list` で確認してください。
- `sdb deploy` や、ほかの `sdb versions` のコマンドと同時に実行しないでください。
- 途中で止まったときは、もう一度実行すると残りを消します。
- `current/` のファイルが壊れていると、使用中のバージョンを判定できないので、何も消しません。このときは、アプリもインデックスを開けません。`sdb deploy` か `sdb versions deploy <id>` を実行すると直ります。

## 検索や列を変えたとき

データだけを更新したときは、`sdb deploy` を実行すれば、公開中のアプリが新しいデータを読みます。検索の設定や列の型を変えたときは、アプリのデプロイも必要です。

| 変えたもの | 必要な作業 |
|---|---|
| データだけ | `sdb deploy` |
| 検索の設定、列の型 | `sdb build`、`sdb deploy`、アプリのデプロイ |

アプリをデプロイするまで、公開中のアプリは前のインデックスを読み続けるので、検索は止まりません。

これは、検索の設定と列の型の組み合わせごとに番号を付け、アプリが自分と同じ番号のインデックスだけを読むためです。番号は、バージョンの ID の後ろの 4 文字に出ます。`sdb build` が番号を `sdb.generated.ts` に書き、`sdb deploy` は、番号が違うとアップロードの前に止まります。

- SDB を更新したときにも、番号が変わることがあります。そのときも、アプリのデプロイが必要だと表示されます。
- 番号が変わったあとの `sdb deploy` は、前の番号のアプリが読むデータを更新しません。アプリは早めにデプロイしてください。
- `sdb versions prune --keep 3` は、番号ごとに 3 つのバージョンを残します。
