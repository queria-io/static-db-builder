---
description: アプリでインデックスを開く createClient と、ファイルの読み方。
sidebar:
  order: 3
---

# アプリから読む

アプリは `static-db-builder/client` の `createClient` に、`sdb build` が生成した `search` と、ファイルの読み方を渡します。`static-db-builder/client` は DuckDB を読み込まないので、アプリのバンドルに DuckDB は入りません。アプリは `sdb.config.ts` も読み込みません。

```ts
import { createClient } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search)
await db.items.byId("001")
```

## 渡すもの

`createClient` の 2 つ目の引数には、次の項目を書きます。`local()` や `workersAssets()` のようにインデックスをサイトと一緒に配信するときは、どれも省略でき、サイトの直下から読みます。それ以外のデプロイ先では、`from` か、`files` と `range` のどちらかを渡します。

| 項目 | 内容 |
|---|---|
| `from` | インデックスを読む場所。[URL](#http-で読む)、`s3()` などの[デプロイ先](#サーバーでクラウドのストレージから読む)、[Worker につないだバケット](#cloudflare-workers-で-r2-から読む)のどれか |
| `fetch(url, init)` | `from` が URL のときに、標準の `fetch` の代わりに呼び出す関数 |
| `files(path)` | デプロイ先の相対パスを受け取り、ファイルの内容を `ArrayBuffer` で返す関数。ファイルがなければ `null` を返し、通信に失敗したら例外を投げる |
| `range(path, offset, length)` | ファイルの一部を返す関数。範囲を指定して読めるデプロイ先で渡すと、ファイル全体ではなく必要な範囲だけを読む |
| `baseURL` | ブラウザで `pagefind()` の検索を使うときの、インデックスのファイルを置いたフォルダの URL。ブラウザはここにある Pagefind のコードを実行するので、利用者の入力から作らない。`from` がページと同じオリジン（スキーム、ホスト、ポート）の URL なら、省略すると `from` を使う |
| `onRead(path, bytes)` | ファイルを読むたびに、パスと読んだバイト数を受け取る関数。読取量を数えるときに使う |
| `memory` | クライアントの間で共有する `Map`。使用中のバージョンと、検索がバージョンごとに一度だけ読むものを覚える。[リクエストの間でバージョンを再利用する](#リクエストの間でバージョンを再利用する)を参照 |
| `maxAge` | `memory` が覚えた使用中のバージョンを、何ミリ秒後に確認し直すか。既定は `60_000`（1 分） |
| `cache` | バージョンごとのファイルを 1 日保存する[キャッシュ](#cloudflare-workers-のキャッシュに保存する)。Cloudflare Workers の `caches.default` など |
| `waitUntil(work)` | 応答を返したあとも処理を続ける関数。渡すと、`cache` への書き込みと、使用中のバージョンの再確認をリクエストが待たない |
| `manifest` | `loadManifest` で先に読んでおいた manifest。渡すと、クライアントはそのバージョンを読む |

## HTTP で読む

`from` が URL のとき、クライアントは URL の後ろに各ファイルのパスをつないで `fetch` で読みます。

```ts
import { createClient } from "static-db-builder/client"

const db = await createClient(search, { from: "https://data.example.com/" })
```

- GitHub Pages のように `/<リポジトリ名>/` で公開する場合は、`from: "/<リポジトリ名>/"` にします。
- ブラウザの外には基準になるサイトがないので、`"/"` ではなく `https://data.example.com/` のような完全な URL を渡します。サイトと一緒に配布するインデックスを読むときも同じです。
- Cloudflare Workers の静的アセットから読む場合は、`{ from: "https://assets.local/", fetch: (url) => env.ASSETS.fetch(url) }` と書きます。Vite の開発サーバーはこのホスト名に 403 を返すので、Cloudflare の Vite プラグインを使うときは、[Cloudflare Workers の検索 API](../guide/apps.md#cloudflare-workers-の検索-api) のようにリクエストのオリジンを使います。

## サーバーでクラウドのストレージから読む

`from` には、`sdb.config.ts` に書いたデプロイ先も渡せます。`s3()`、`gcs()`、`r2()`、`local(directory, { versioned: true })` などです。[デプロイ先の認証情報](hosts.md#認証情報)で読むので、バケットを公開する必要はありません。

```ts
import { createClient } from "static-db-builder/client"
import { gcs } from "static-db-builder/host/gcs"

const host = gcs({ bucket: "my-data" })
const db = await createClient(search, { from: host })
```

- デプロイ先は、リクエストを処理する関数の外で 1 回だけ作ります。クライアントは、デプロイ先が取得した認証情報を使い回します。
- [AWS Lambda と Cloud Run](../guide/apps.md#aws-lambda-と-cloud-run-の検索-api) など、サーバーの Node.js で動くコードで使います。ブラウザに認証情報を渡してはいけないので、ブラウザでは使わないでください。
- ストレージが混雑しているときや応答がないときは、読み込みを 3 回まで試し（1 回につき最長 10 秒）、それでも失敗すると `SDB_READ_FAILED` のエラーになります。

## Cloudflare Workers で R2 から読む

R2 のバケットを Worker に `BUCKET` としてつないで `from` に渡すと、バケットを公開せずに読めます。読み取りに失敗したときは、もう一度だけ読み直します。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { from: env.BUCKET })
```

## 読むバージョン

クライアントは、作ったときに使用中だったバージョンを読み続けます。新しいバージョンを読むには、クライアントを作り直します。アプリは、自分と同じ検索の設定と列の型で作られたバージョンだけを読みます。詳しくは[検索や列を変えたとき](../guide/deploy.md#検索や列を変えたとき)を参照してください。

## リクエストの間でバージョンを再利用する

`sdb deploy` を使うデプロイ先では、`createClient` は最初に、使用中のバージョンとその manifest を読みます。クライアントは同じバージョンを読み続けるので、サーバーではリクエストごとにクライアントを作ります。`memory` に `Map` を渡すと、前のクライアントが読んだものを使うので、リクエストごとに読み直さずに済みます。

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

- `Map` は、リクエストを処理する関数の外で、インデックスごとに 1 つ作ります。
- `memory` が働くのは、`from` のバケットやホストが、どのリクエストでも同じオブジェクトのときだけです。`s3()` などのホストは、関数の外で 1 回だけ作ってください。
- 自分で書いた `files` や `fetch` が違っても、クライアントは読む場所の違いを区別できません。顧客ごとにインデックスを分けるときは、`Map` も顧客ごとに分けてください。同じ `Map` を使うと、別の顧客の行を返すことがあります。
- 使用中のバージョンは、前に確認してから 1 分を過ぎると確認し直します。間隔は `maxAge` で変えられます。確認を始めたリクエストは、確認が終わるのを待ちます。`waitUntil` を渡すと、そのリクエストは覚えているバージョンを使い、あとのリクエストが新しいバージョンを使います。確認に失敗したときは、覚えているバージョンを使い続け、同じ時間が過ぎたあとにもう一度確認します。
- `memory` は、sstable エンジンのインデックスファイル、前方一致の検索のファイル一覧、sqlite エンジンが読んだファイルの部分も覚えます。ほかのバージョンのものは捨てます。
- Cloudflare Workers では、別のリクエストが始めた読み込みを待てません。`memory` が覚えるのは読み終えたものだけです。`createClient` が返す Promise も、リクエストの間で使い回さないでください。

### Cloudflare Workers のキャッシュに保存する

Cloudflare が Worker を新しい isolate で起動すると、`memory` は空になります。`cache` を渡すと、クライアントは読んだものをデータセンターの [Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) にも保存するので、新しい isolate が R2 から読み直さずに済みます。

```ts
import { waitUntil } from "cloudflare:workers"

const db = await createClient(search, { from: env.BUCKET, memory, cache: caches.default, waitUntil })
```

- 保存するのは、内容が変わらないファイルだけです。使用中のバージョンを示すファイルは毎回ストレージから読むので、バージョンの切り替えはこれまでどおり反映されます。
- `from` がバケットかホストのときに使えます。URL から読むときは、`fetch` のキャッシュが使われます。
- キャッシュの読み書きに失敗したときや、ファイルの一部しか保存されていないときは、ストレージから読みます。
- `ctx` の `waitUntil` を使うときは、`(work) => ctx.waitUntil(work)` を渡します。`ctx.waitUntil` をそのまま渡すと、エラーになります。
- `*.workers.dev` では、Cache API に何も保存されません。カスタムドメインを使ってください。

### バージョンを応答に含める

データのバージョンを応答に含めるときは、[manifest](#manifest) を読み、クライアントにも渡します。

```ts
const options = { from: env.BUCKET, memory }
const manifest = await loadManifest(search, options)
const db = await createClient(search, { ...options, manifest })
```

## エラー

クライアントは `SdbError` を投げます。エラーの種類は `code` で分かります。メッセージは変わることがあるので、`code` で判定してください。

| `code` | 意味 | 対処 |
|---|---|---|
| `SDB_INVALID_ARGUMENT` | 検索か `createClient` に渡した値の型が違う、知らないオプションがある、または、`range` など必要なものを渡していない | 呼び出しを直す。利用者の入力なら 400 エラーを返す |
| `SDB_MISSING_FILE` | インデックスのファイルが無い | アップロードを確認する。バージョンが消されていたら、クライアントを作り直す |
| `SDB_INCOMPATIBLE_INDEX` | アプリとインデックスを、違う設定や違うバージョンの SDB で作った | ビルドし直し、インデックスとアプリをデプロイする |
| `SDB_READ_FAILED` | サーバーに接続できない、または、サーバーがエラーかインデックスのファイルと違う内容を返した | もう一度実行する。続くときは、サーバーがインデックスのファイルを返し、ないファイルに 404 を返すかを確認する |

```ts
try {
  return Response.json(await db.items.byId(id))
} catch (error) {
  if ((error as { code?: string }).code === "SDB_INVALID_ARGUMENT")
    return new Response("bad request", { status: 400 })
  throw error
}
```

- 検索は値の型を変換しません。整数の列には `byId("1")` ではなく `byId(1)` と書きます。URL から取った値は文字列なので、先に変換してください。
- `message` をそのまま利用者に返さないでください。バケットの名前やファイルのパスが入ることがあります。
- 応答がないままリクエストが失敗したときは、`SDB_READ_FAILED` のエラーの `cause` に元のエラーが入ります。
- 自分で書いた `files` と `range` のエラーは、そのまま投げます。
- TypeScript では、`SdbError` と `SdbErrorCode` を `static-db-builder/client` から import できます。

## manifest

`loadManifest(search)` は、使用中のバージョンの `manifest.json` の内容を返します。次の項目は、データの更新日を表示する場合などにアプリで使えます。

| 項目 | 内容 |
|---|---|
| `sourceVersion` | 元データのバージョン |
| `sourceCreatedAt` | 元データのそのバージョンが作られた日時を表す文字列。CSV や Parquet のファイルのように日時が分からない元データでは `null` |
| `revision` | インデックスのこのバージョンを識別する SHA-256。`sdb versions list` は先頭の 8 文字を表示する |
| `files`、`bytes` | ファイルの数と合計のサイズ |
| `format` | manifest の形式の番号。[形式の番号](internals.md#形式の番号)を参照 |
| `engines` | エンジンごとの形式の番号とメタデータ。メタデータはエンジンだけが読むもので、どのリリースでも変わることがある |
