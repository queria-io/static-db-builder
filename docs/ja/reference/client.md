---
description: アプリでインデックスを開く createClient と、ファイルの読み方。
sidebar:
  order: 3
---

# クライアント API

アプリでは、`createClient` でインデックスを開き、返ってきた `db` で検索します。1 つ目の引数には、`sdb build` が作った `search` を渡します。

```ts
import { createClient } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search)
await db.items.byId("001")
```

`static-db-builder/client` に DuckDB は含まれません。DuckDB を使うのは、ビルドのときだけです。

## 渡すもの

`createClient` の 2 つ目の引数には、読む場所などを書きます。

- インデックスがサイトの直下の `sdb/` にあるときは、何も書かなくてもかまいません。
- ほかの場所にあるときは、`from` を書きます。
- 読む方法を自分で作るときは、`files` と `range` を書きます。

| 項目 | 内容 |
|---|---|
| `from` | インデックスを読む場所。[URL](#http-で読む)、`s3()` などの[デプロイ先](#サーバーでクラウドのストレージから読む)、[Worker につないだバケット](#cloudflare-workers-で-r2-から読む)のどれか |
| `fetch(url, init)` | `from` が URL のときに、標準の `fetch` の代わりに使う関数 |
| `files(path)` | ファイル全体を読む関数。`sdb/manifest.json` のようなパスを受け取り、内容を `ArrayBuffer` で返す。ファイルがなければ `null` を返し、通信に失敗したら例外を投げる |
| `range(path, offset, length)` | ファイルの一部を読む関数。`sqlite()` や `nearest()` などの検索で必要 |
| `baseURL` | ブラウザで `pagefind()` を使うときの、インデックスがあるフォルダの URL。`from` がページと同じサイトの URL なら省略できる。ブラウザはここにある Pagefind のコードを実行するので、利用者の入力から URL を作らない |
| `onRead(path, bytes)` | ファイルを読むたびに呼ばれる関数。読んだファイルのパスとバイト数を受け取る |
| `memory` | 前に読んだものを覚えておく `Map`。[リクエストの間でバージョンを再利用する](#リクエストの間でバージョンを再利用する)を参照 |
| `maxAge` | `memory` を使うときに、新しいバージョンがあるかを確認する間隔（ミリ秒）。既定は `60_000`（1 分） |
| `cache` | 読んだファイルを 1 日保存する[キャッシュ](#cloudflare-workers-のキャッシュに保存する)。Cloudflare Workers の `caches.default` など |
| `waitUntil(work)` | 応答を返したあとも処理を続ける関数。渡すと、`cache` への保存と新しいバージョンの確認が終わる前に、応答を返せる |
| `manifest` | `loadManifest` で読んだ [manifest](#manifest)。渡すと、そのバージョンを読む |

## HTTP で読む

`from` に、インデックスを置いた場所の URL を渡します。

| インデックスを置いた場所 | 渡す URL |
|---|---|
| サイトと一緒に公開した | `sdb/` フォルダがある場所の URL |
| `sdb deploy` でアップロードした | バケットか CDN の URL。`prefix` を設定したときは、末尾に付ける |

```ts
import { createClient } from "static-db-builder/client"

const db = await createClient(search, { from: "https://data.example.com/" })
```

- GitHub Pages のように `/<リポジトリ名>/` で公開する場合は、`from: "/<リポジトリ名>/"` にします。
- Node.js などのサーバーで読むときは、`"/"` ではなく、`https://data.example.com/` のように `https://` から書きます。
- Cloudflare Workers の静的アセットから読む場合は、`{ from: "https://assets.local/", fetch: (url) => env.ASSETS.fetch(url) }` と書きます。Cloudflare の Vite プラグインを使うときは、このホスト名では 403 になります。[Cloudflare Workers の検索 API](../guides/apps.md#cloudflare-workers-の検索-api) の例のように、リクエストの URL を使ってください。

## サーバーでクラウドのストレージから読む

`from` に、`sdb.config.ts` の `host` と同じ `s3()`、`gcs()`、`r2()`、`local(directory, { versioned: true })` を渡します。[認証情報](hosts.md#認証情報)を使って読むので、バケットを公開する必要はありません。

```ts
import { createClient } from "static-db-builder/client"
import { gcs } from "static-db-builder/host/gcs"

const host = gcs({ bucket: "my-data" })
const db = await createClient(search, { from: host })
```

- ブラウザでは使わないでください。認証情報が、サイトを見る人に渡ってしまいます。[AWS Lambda と Cloud Run](../guides/apps.md#aws-lambda-と-cloud-run-の検索-api) など、サーバーの Node.js で使います。
- 例の `host` は、リクエストを処理する関数の外で 1 回だけ作ります。取得した認証情報を、次のリクエストでも使えます。
- 読み込みに失敗したときは、3 回まで試します。1 回につき 10 秒まで待ちます。それでも失敗すると、`SDB_READ_FAILED` のエラーになります。

## Cloudflare Workers で R2 から読む

Worker の設定で R2 のバケットに `BUCKET` という名前を付け、`from` に渡します。バケットを公開する必要はありません。読み込みに失敗したときは、もう 1 回だけ試します。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { from: env.BUCKET })
```

## 読むバージョン

`db` は、作ったときのバージョンを読み続けます。データを更新したあとで新しいバージョンを読むには、`createClient` をもう一度呼びます。

クラウドのストレージに置くときは、検索の設定や列を変えると、アプリのデプロイも必要です。[検索や列を変えたとき](../guides/deploy.md#検索や列を変えたとき)を参照してください。

## リクエストの間でバージョンを再利用する

検索の API では、リクエストのたびに `createClient` を呼びます。1 つの `db` を使い続けると、データを更新しても前のバージョンを読むためです。

`createClient` を呼ぶと、使用中のバージョンを確認するためにファイルを読みます。`memory` に `Map` を渡すと、前のリクエストで読んだものを使うので、2 回目からの待ち時間が短くなります。

```ts
// Cloudflare Workers
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const memory = new Map()

export default {
  async fetch(request: Request, env: { BUCKET: R2Bucket }) {
    const db = await createClient(search, { from: env.BUCKET, memory })
    const id = new URL(request.url).searchParams.get("id") ?? ""
    return Response.json(await db.items.byId(id))
  },
}
```

使うときは、次のことを守ってください。

- `Map` は、リクエストを処理する関数の外で、インデックスごとに 1 つ作ります。
- 顧客ごとにインデックスを分けていて、`files` や `fetch` を自分で書いているときは、`Map` も顧客ごとに分けます。同じ `Map` を使うと、別の顧客のデータを返すことがあります。
- `from` に `s3()` などを渡すときは、関数の外で 1 回だけ作ったものを渡します。リクエストのたびに作ると、`memory` が使われません。
- Cloudflare Workers では、`createClient` が返す Promise を、ほかのリクエストで使わないでください。別のリクエストが始めた読み込みは待てません。

新しいバージョンがあるかは、1 分ごとに確認します。間隔は `maxAge` で変えられます。

- 確認の時間になると、そのとき来たリクエストが、確認が終わるまで待ちます。`waitUntil` を渡すと、待たずに前のバージョンで応答し、次のリクエストから新しいバージョンを使います。
- 確認に失敗したときは、前のバージョンを使い続け、`maxAge` の時間が過ぎたらもう一度確認します。

### Cloudflare Workers のキャッシュに保存する

Cloudflare が Worker を起動し直すと、`memory` は空になります。`cache` を渡すと、読んだファイルを Cloudflare の [Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) にも保存するので、起動し直したあとも R2 から読まずに済みます。

```ts
import { waitUntil } from "cloudflare:workers"

const db = await createClient(search, { from: env.BUCKET, memory, cache: caches.default, waitUntil })
```

- カスタムドメインで公開してください。`*.workers.dev` では、Cache API に何も保存されません。
- `from` にバケットか、`s3()` などを渡したときに使えます。
- 使用中のバージョンを示すファイルは保存しないので、バージョンの切り替えが遅れることはありません。
- `ctx` の `waitUntil` を使うときは、`waitUntil: (work) => ctx.waitUntil(work)` と書きます。`ctx.waitUntil` をそのまま渡すと、エラーになります。

### バージョンを応答に含める

どのバージョンのデータで検索したかを応答に入れるときは、先に [manifest](#manifest) を読み、それを `createClient` に渡します。

```ts
const options = { from: env.BUCKET, memory }
const manifest = await loadManifest(search, options)
const db = await createClient(search, { ...options, manifest })
```

## エラー

検索や `createClient` に失敗すると、`SdbError` を投げます。エラーの種類は `code` で判定してください。メッセージは、SDB を更新すると変わることがあります。

| `code` | 意味 | 対処 |
|---|---|---|
| `SDB_INVALID_ARGUMENT` | 渡した値の型が違う。存在しない項目を渡した。`range` など、必要なものを渡していない | コードを直す。利用者が入力した値なら、400 エラーを返す |
| `SDB_MISSING_FILE` | インデックスのファイルがない | アップロードしたか確認する。古いバージョンが消されたときは、`createClient` をもう一度呼ぶ |
| `SDB_INCOMPATIBLE_INDEX` | アプリとインデックスを、違う設定か、違うバージョンの SDB で作っている | ビルドし直し、インデックスとアプリをデプロイする |
| `SDB_READ_FAILED` | サーバーに接続できない。サーバーがエラーや、インデックスではない内容を返した | もう一度試す。続くときは、サーバーがファイルを正しく返し、存在しないファイルに 404 を返すか確認する |

```ts
try {
  return Response.json(await db.items.byId(id))
} catch (error) {
  if ((error as { code?: string }).code === "SDB_INVALID_ARGUMENT")
    return new Response("bad request", { status: 400 })
  throw error
}
```

- `message` を利用者に見せないでください。バケットの名前やファイルのパスが入ることがあります。
- 整数の列は、`byId("1")` ではなく `byId(1)` のように数値で検索します。URL から取り出した値は文字列なので、先に変換してください。
- 通信に失敗したときは、`SDB_READ_FAILED` のエラーの `cause` に、元のエラーが入ります。
- 自分で書いた `files` と `range` が投げたエラーは、`SdbError` に変わらず、そのまま届きます。
- 型の `SdbError` と `SdbErrorCode` は、`static-db-builder/client` から import できます。

## manifest

manifest は、インデックスの作成元やファイルの数を書いたファイルです。`loadManifest(search)` で、使用中のバージョンの内容を取得できます。2 つ目の引数は `createClient` と同じです。データの更新日を画面に出すときなどに使います。

| 項目 | 内容 |
|---|---|
| `sourceVersion` | 元データのバージョン |
| `sourceCreatedAt` | 元データが作られた日時の文字列。CSV や Parquet では分からないので `null` |
| `revision` | インデックスのバージョンを表す SHA-256。`sdb versions list` には、先頭の 8 文字が出る |
| `files`、`bytes` | ファイルの数と合計のサイズ |
| `format` | manifest の形式の番号。[形式の番号](internals.md#形式の番号)を参照 |
| `engines` | 検索のために SDB が使う情報。内容は、SDB を更新すると変わることがある |
