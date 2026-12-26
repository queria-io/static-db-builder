---
description: アプリでインデックスを開く createClient と、ファイルの読み方。
sidebar:
  order: 3
---

# アプリから読む

アプリは `static-db-builder/client` の `createClient` に、`sdb build` が生成した `search` と、ファイルの読み方を渡します。`static-db-builder/client` は DuckDB を読み込まないので、アプリのバンドルに DuckDB は入りません。アプリは `sdb.config.ts` も読み込みません。

```ts
import { createClient, httpFiles } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search, { files: httpFiles("/") })
await db.items.byId("001")
```

## 渡すもの

| 項目 | 内容 |
|---|---|
| `files(path)` | デプロイ先の相対パスを受け取り、ファイルの内容を `ArrayBuffer` で返す関数。ファイルがなければ `null` を返し、通信に失敗したら例外を投げる |
| `range(path, offset, length)` | ファイルの一部を返す関数。範囲を指定して読めるデプロイ先で渡すと、ファイル全体ではなく必要な範囲だけを読む |
| `baseURL` | Pagefind の検索で、Pagefind のコードを読む URL。ブラウザで `pagefind()` の検索を使うときに渡す |
| `onRead(path, bytes)` | ファイルを読むたびに、パスと読んだバイト数を受け取る関数。読取量を数えるときに使う |
| `memory` | クライアントの間で共有する `Map`。検索がバージョンごとに一度だけ読むものを覚える。[リクエストの間でバージョンを再利用する](#リクエストの間でバージョンを再利用する)を参照 |
| `manifest` | `loadManifest` で先に読んでおいた manifest。渡すと、インデックスを開くための読み込みが減る。[リクエストの間でバージョンを再利用する](#リクエストの間でバージョンを再利用する)を参照 |

## HTTP で読む

`httpFiles(url)` と `httpRange(url)` は、`url` の後ろにパスをつないで `fetch` で読む関数を返します。2 つ目の引数に `fetch` の代わりの関数を渡せます。

```ts
import { createClient, httpFiles, httpRange } from "static-db-builder/client"

const url = "https://data.example.com/"
const db = await createClient(search, { files: httpFiles(url), range: httpRange(url) })
```

- GitHub Pages のように `/<リポジトリ名>/` で公開する場合は、`httpFiles("/<リポジトリ名>/")` にします。
- Cloudflare Workers の静的アセットから読む場合は、`files` を `httpFiles("https://assets.local/", (url) => env.ASSETS.fetch(url))` にします。Vite の開発サーバーはこのホスト名に 403 を返すので、Cloudflare の Vite プラグインを使うときは、[Cloudflare Workers の検索 API](../guide/apps.md#cloudflare-workers-の検索-api) のようにリクエストのオリジンを使います。

## サーバーでクラウドのストレージから読む

`hostFiles(host)` は、`sdb.config.ts` に書いたデプロイ先を読む `files` と `range` を返します。`s3()`、`gcs()`、`azureBlob()`、`r2()`、`local(directory, { versioned: true })` などを渡せます。[デプロイ先の認証情報](hosts.md#認証情報)で読むので、バケットを公開する必要はありません。

```ts
import { createClient, hostFiles } from "static-db-builder/client"
import { gcs } from "static-db-builder/host/gcs"

const db = await createClient(search, hostFiles(gcs({ bucket: "my-data" })))
```

- [AWS Lambda・Cloud Run・Azure Functions](../guide/apps.md#aws-lambdacloud-runazure-functions-の検索-api) など、サーバーの Node.js で動くコードで使います。ブラウザに認証情報を渡してはいけないので、ブラウザでは使わないでください。
- ストレージが混雑しているときや応答がないときは、読み込みを 3 回まで試し（1 回につき最長 10 秒）、それでも失敗すると `SDB_READ_FAILED` のエラーになります。

## Cloudflare Workers で R2 から読む

R2 のバケットを Worker に `BUCKET` としてつなぐと、バケットを公開せずに読めます。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated"

const db = await createClient(search, {
  files: async (path) => (await env.BUCKET.get(path))?.arrayBuffer() ?? null,
  range: async (path, offset, length) => {
    const object = await env.BUCKET.get(path, { range: { offset, length } })
    if (!object) throw Error("missing " + path)
    return object.arrayBuffer()
  },
})
```

## 読むバージョン

クライアントは、作ったときに使用中だったバージョンを読み続けます。新しいバージョンを読むには、クライアントを作り直します。アプリは、自分と同じ検索の設定と列の型で作られたバージョンだけを読みます。詳しくは[検索や列を変えたとき](../guide/deploy.md#検索や列を変えたとき)を参照してください。

## リクエストの間でバージョンを再利用する

`sdb deploy` を使うデプロイ先では、`createClient` は最初に、使用中のバージョンとその manifest を読みます。リクエストごとにクライアントを作るサーバーでは、`loadManifest` で manifest を一度読み、各クライアントに渡せます。

```ts
import { createClient, loadManifest, type Manifest } from "static-db-builder/client"
import { search } from "./sdb.generated"

let loaded: { manifest: Manifest; at: number } | undefined
const memory = new Map<string, unknown>()

async function open() {
  if (!loaded || Date.now() - loaded.at > 60_000) {
    const manifest = await loadManifest(search.destination, files)
    loaded = { manifest, at: Date.now() }
  }
  return createClient(search, { files, range, manifest: loaded.manifest, memory })
}
```

- クライアントは、渡した manifest のバージョンを読みます。この例では、切り替えてから 1 分以内に新しいバージョンを読み始めます。
- `memory` は sstable エンジンのインデックスファイル、前方一致の検索のファイル一覧、sqlite エンジンが読んだファイルの部分を覚えます。読むのは、バージョンごとに、それを最初に使うクライアントだけになります。読み終えたものだけを覚え、ほかのバージョンのものは捨てます。`Map` はインデックスごとに 1 つ作ってください。
- 例のように、古くなった manifest は読み直してください。渡した manifest を、クライアントが新しいものに替えることはありません。
- 再利用するのは、読み終えた manifest にしてください。Cloudflare Workers では、別のリクエストが始めた読み込みを待てません。
- アプリと一緒にデプロイするインデックスでは、manifest を一度読んで、そのまま使い続けられます。

## エラー

クライアントは `SdbError` を投げます。エラーの種類は `code` で分かります。メッセージは変わることがあるので、`code` で判定してください。

| `code` | 意味 | 対処 |
|---|---|---|
| `SDB_INVALID_ARGUMENT` | 検索に渡した値の型が違う、知らないオプションがある、または、エンジンに必要な `range` を `createClient` に渡していない | 呼び出しを直す。利用者の入力なら 400 エラーを返す |
| `SDB_MISSING_FILE` | インデックスのファイルが無い | アップロードを確認する。バージョンが消されていたら、クライアントを作り直す |
| `SDB_INCOMPATIBLE_INDEX` | アプリとインデックスを、違う設定や違うバージョンの SDB で作った | ビルドし直し、インデックスとアプリをデプロイする |
| `SDB_READ_FAILED` | サーバーがエラーを返した、または、求めたバイト数より少なく返した | もう一度実行する |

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
- 自分で書いた `files` と `range`、`fetch` のエラーは、そのまま投げます。
- TypeScript では、`SdbError` と `SdbErrorCode` を `static-db-builder/client` から import できます。

## manifest

`loadManifest()` は、`manifest.json` の内容を返します。次の項目は、データの更新日を表示する場合などにアプリで使えます。

| 項目 | 内容 |
|---|---|
| `sourceVersion` | 元データのバージョン |
| `sourceCreatedAt` | 元データのそのバージョンが作られた日時を表す文字列。CSV や Parquet のファイルのように日時が分からない元データでは `null` |
| `revision` | インデックスのこのバージョンを識別する SHA-256。`sdb versions list` は先頭の 8 文字を表示する |
| `files`、`bytes` | ファイルの数と合計のサイズ |
| `format` | manifest の形式の番号。[形式の番号](internals.md#形式の番号)を参照 |
| `engines` | エンジンごとの形式の番号とメタデータ。メタデータはエンジンだけが読むもので、どのリリースでも変わることがある |
