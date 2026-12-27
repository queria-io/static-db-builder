---
description: sdb deploy で、インデックスをクラウドのストレージやサーバーに置き、新しいバージョンに切り替える。
sidebar:
  order: 11
---

# デプロイして切り替える

インデックスを公開する方法は、デプロイ先によって 2 通りあります。

- アプリの公開フォルダや Cloudflare Workers の静的アセットに置く場合は、`sdb build` で作ったインデックスをアプリと一緒にデプロイします。インデックスのバージョンは、アプリのデプロイで切り替わります。
- クラウドのストレージやサーバーのフォルダに置く場合は、`sdb deploy` を使います。このページでは、この方法を説明します。

`sdb deploy` は、インデックスをビルドし、アップロードし、配信先から読んで検査し、新しいバージョンに切り替えます。デプロイ先ごとの書き方と上限は[デプロイ先](../reference/hosts.md)にあります。

## アプリと一緒にデプロイする

`sdb build` は、`manifest.json` を決まった場所に書き、ほかのファイルを、内容から決まる名前のフォルダに書きます。ビルドのたびに、フォルダ全体を置き換えます。

- `manifest.json` は、ブラウザと CDN が読むたびに確認するように設定します。例えば `Cache-Control: no-cache` を付けます。ほかのファイルは内容が変わらないので、長くキャッシュできます。
- デプロイの前から開いているクライアントは、前の manifest を使います。前のファイルが無くなると、そのクライアントの検索はエラーになります。ページを読み直すなどして、クライアントを作り直してください。デプロイの後に作ったクライアントは、新しいファイルを読みます。

## クラウドのストレージに置く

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

バケットは先に作り、読み取り、書き込み、一覧ができる認証情報を環境変数に設定してください。Amazon S3 では `AWS_ACCESS_KEY_ID` と `AWS_SECRET_ACCESS_KEY` です。Google Cloud Storage、Cloudflare R2、S3 と同じ API を持つサービスの書き方と環境変数は、[クラウドのストレージ](../reference/hosts.md#クラウドのストレージ)にあります。設定ファイルに認証情報を書かないでください。生成コードには、認証情報もバケット名も入りません。

各クラウドの CLI でログインしている場合は、次のように一時的な認証情報を設定できます。

```sh
# AWS
eval "$(aws configure export-credentials --format env)"

# Google Cloud
export GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)"
```

- Amazon S3 のバケットに必要な権限は次のとおりです。`sdb versions prune` はファイルの削除もします。

  Amazon S3 では、次のポリシーで `sdb deploy` と `prune` のすべての操作を許可できます。読むだけのアプリに必要なのは、`s3:GetObject` と `s3:ListBucket` です。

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

- Cloud Run ジョブや Amazon ECS などでは、認証情報を設定する必要はありません。[実行している環境の権限](../reference/hosts.md#認証情報)を使います。
- 1 つのバケットに複数のインデックスを置く場合は、`prefix: "items/"` のようにフォルダを分けます。
- R2 で管轄区域を指定したバケットには、`jurisdiction: "eu"` のように書きます。
- 1 ファイルの上限は 1 GiB です。
- アップロードする前のインデックスは、ローカルの `./.sdb/build` に書きます。`.sdb/` を `.gitignore` に追加してください。

アプリは、同じ場所からファイルを読みます。バケットか、その前に置いた CDN の URL を渡します。`prefix` を指定した場合は、URL の後ろに付けてください。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { from: "https://data.example.com/" })
```

- ファイルは、認証なしで読めるように公開してください。ブラウザから別のドメインのファイルを読む場合は、CORS で `GET` と `Range` ヘッダーを許可します。
- CDN はストレージのサービスとは別に用意します。`current/` のファイルは `no-cache`、それ以外は 1 年間キャッシュできる `Cache-Control` を付けて置くので、CDN はこの指定に従う設定にしてください。バージョンを切り替えたときに、CDN のキャッシュを消す必要はありません。

Cloudflare Workers では、R2 のバケットを公開せずに読めます。書き方は[アプリから読む](../reference/client.md#cloudflare-workers-で-r2-から読む)にあります。

クライアントは、作ったときに使用中だったバージョンを読み続けます。

## 自分のサーバーに置く

S3 と同じ API を持つストレージを自分で動かしている場合は、`s3()` の `endpoint` に URL を書きます。

サーバーのフォルダを nginx などで公開する場合は、`local()` に `versioned: true` を付けます。`sdb deploy` は、そのフォルダにバージョンごとのファイルを書き、クラウドのストレージと同じように切り替えます。

```ts
import { local } from "static-db-builder/host/local"

host: local("/srv/sdb", { versioned: true })
```

アプリの `from` には、`/srv/sdb` を公開した URL を書きます。サーバーでは `Cache-Control` を設定してください。次は nginx の例です。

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

- `sdb deploy` は、このフォルダに書き込めるマシンで実行します。別のマシンでビルドする場合は、ローカルのフォルダにデプロイしてから、rsync などで `builds/`、`versions/`、`current/` の順に送ります。`current/` を先に送ると、アプリがまだ届いていないファイルを読もうとします。
- 名前が `.` で始まるファイルは、書き込みの途中で使うものです。公開や転送の対象から外してください。
- `versioned` を付けない `local()` では、インデックスをアプリと一緒にデプロイします。バージョンの切り替えは、アプリのデプロイで行います。

## アップロードと切り替えを分ける

| コマンド | 動作 |
|---|---|
| `sdb deploy` | ビルド、アップロード、検査、切り替えを続けて行う |
| `sdb versions upload` | ビルド、アップロード、検査を行う。使用中のバージョンは変わらない |
| `sdb versions deploy <id>` | アップロード済みのバージョンに切り替える。前のバージョンに戻すときも使う |
| `sdb versions compare <id> [<id>]` | 使用中のバージョンとほかのバージョン、または 2 つのバージョンの検索を比較する。[`check.compare`](check.md#使用中のバージョンと比較する) が必要。何も変更しない |
| `sdb versions list` | アップロード済みのバージョンを、新しい順に表示する |
| `sdb versions prune --keep <数>` | 新しい順に指定した数のバージョンと、使用中のバージョンを残して、ほかを消す |

- アップロードや検査に失敗したときは切り替えません。もう一度実行すると、届いていないファイルだけを送ります。
- 検査では、ファイルの数と合計のサイズを確認し、`check` に書いた検索を配信先のファイルで実行します。前のインデックスとの比較は、アップロードの前に行います。
- `check` に `compare` があると、使用中のバージョンと答えや読取量を比較します。上限を超えた場合は、新しいバージョンをアップロードしますが、切り替えません。[使用中のバージョンと比較する](check.md#使用中のバージョンと比較する)を参照してください。
- ビルドを始めてから切り替えるまでの間に、別のデプロイが切り替えていた場合は、上書きせずに止まります。
- `<id>` は `327de512-dd37` のような形です。後ろの 4 文字が同じバージョンは、同じアプリで読めます。
- 前のバージョンに戻した後も、次の `sdb deploy` は今の元データを公開します。元データが直るまで、定期的なデプロイを止めてください。
- `sdb deploy` は過去のバージョンを消しません。消すときは、デプロイの後に `sdb versions prune --keep 3` を実行します。[検索と列](#検索や列を変えたとき)の組み合わせごとに 3 つと、使用中のバージョンが残ります。
- アプリは、クライアントを作ったときに使用中だったバージョンを読み続けます。`sdb deploy` の後に `prune` を実行する場合は、動いているアプリが読むファイルを消さないように、2 つ以上残してください。`engine/parquet` の検索は、必要なファイルが消されているとエラーになります。
- 新しい順は、アップロードした時刻で決まります。前のバージョンに戻していた場合や、切り替えずに複数のバージョンをアップロードした場合は、直前まで使用中だったバージョンが残る数を `sdb versions list` で確認してください。
- `prune` は、`sdb deploy`、`sdb versions upload`、`sdb versions deploy` と同時に実行しないでください。`prune` が途中で止まったときは、もう一度実行すると残りを消します。認証情報には、ファイルを削除する権限も必要です。
- `current/` のファイルが壊れると、それを使うアプリはインデックスを開けません。`sdb deploy` か `sdb versions deploy <id>` を実行すると、書き直します。それまで `prune` は、使用中のバージョンを判断できないので、何も削除しません。

## 検索や列を変えたとき

使用中のバージョンは、検索の設定、列の型、ファイルの形式の組み合わせごとに記録します。`sdb build` は、その組み合わせの番号を生成コードに書きます。アプリは、自分の番号のバージョンだけを読みます。

| 変えたもの | 公開中のアプリ | 必要な作業 |
|---|---|---|
| データだけ | 新しいインデックスを読む | `sdb deploy` |
| 検索の設定、列の型 | 前のインデックスを読み続ける | `sdb build`、`sdb deploy` の後に、新しい生成コードでアプリをデプロイする |

番号が生成コードのものと違うとき、`sdb deploy` はアップロードの前に止まります。定期実行によって、公開中のアプリが前のデータを読み続けることを防ぐためです。新しい番号は `sdb build` が書きます。SDB の更新でも番号が変わることがあります。その後の `sdb deploy` は、アプリのデプロイが必要なことを表示します。前の組み合わせのアプリが読むデータは、その後の `sdb deploy` では更新されません。
