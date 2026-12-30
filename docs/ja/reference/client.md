---
description: インデックスを開く createClient のオプション、読み込み方法、キャッシュ、エラー、manifest のリファレンス。
sidebar:
  order: 3
---

# クライアント API

アプリからは `createClient` でインデックスを開き、返された `db` 経由でクエリを実行します。第 1 引数には `sdb build` が生成した `search` を渡します。

```ts
import { createClient } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search)
await db.items.byId("001")
```

`static-db-builder/client` に DuckDB は含まれません。DuckDB を使用するのはビルド時のみです。

## オプション

`createClient` の第 2 引数でインデックスの参照先や動作オプションを指定します。

- インデックスがサイト直下の `sdb/` にある場合は省略できます。
- 別の URL、クラウドストレージ、Worker バインディングから読む場合は `from` を指定します。
- 独自の読み込み処理を使う場合は `files`（必要に応じて `range`）を指定します。

| オプション | 説明 |
|---|---|
| `from` | インデックスの参照先。[URL](#http-で読む)、`s3()` などの[クラウドストレージ](#サーバーでクラウドストレージから読む)、または [Worker の R2 バインディング](#cloudflare-workers-で-r2-から読む) |
| `fetch(url, init)` | `from` が URL のときに標準 `fetch` の代わりに使う関数 |
| `files(path, signal?)` | ファイル全体（例: `sdb/manifest.json`）を `ArrayBuffer` として読む関数。ファイルが存在しない場合は `null` を返し、通信失敗時は例外をスローする |
| `range(path, offset, length)` | ファイルの指定バイト範囲を読む関数。`sqlite()`、`sstable`、`nearest()`、`pmtiles()` などの検索関数で必要 |
| `baseURL` | ブラウザで `pagefind()` を使う場合のインデックスディレクトリ URL。`from` が同一オリジンなら省略可。ブラウザがこの URL の Pagefind コードを実行するため、ユーザー入力から組み立てないこと |
| `onRead(path, bytes, { start, end, offset })` | 読み取りごとに呼ばれるコールバック。ファイルパス、読み取りデータ量（バイト数）、開始と終了の時刻（ミリ秒）を受け取る。`offset` は部分読み取りの先頭の位置。[検索が遅い、読み取りデータ量が多い](../guides/troubleshooting.md#検索が遅い読み取りデータ量が多い)を参照 |
| `memory` | バージョン情報や読み取り結果をリクエスト間で保持する `Map`。[リクエストの間でバージョンを再利用する](#リクエストの間でバージョンを再利用する)を参照 |
| `maxAge` | `memory` 利用時に新バージョンを確認する間隔（ミリ秒）。既定値: `60_000`（1 分） |
| `cache` | 読み込んだファイルを 1 日保持する[キャッシュ](#cloudflare-workers-のキャッシュに保存する)（Cloudflare Workers の `caches.default` など） |
| `waitUntil(work)` | レスポンス返却後もバックグラウンド処理を継続する関数。`cache` への書き込みやバージョン確認の完了を待たずに応答できる |
| `manifest` | `loadManifest` で取得済みの [manifest](#manifest)。指定するとそのバージョンに固定して読む |

検索を中止したときに通信も止めるには、独自の `fetch` で `init.signal` を引き継ぐか、`files` の第 2 引数を通信先に渡してください。`onRead` は読み取りが完了したときに呼ばれるため、中止するまでに受信したバイト数は含みません。

## HTTP で読む

`from` にインデックス配信先のベース URL を渡します。

| 配信方法 | 渡す URL |
|---|---|
| サイトと一緒に公開 | `sdb/` ディレクトリがあるベース URL |
| `sdb deploy` でアップロード | バケットまたは CDN の URL（`prefix` を設定している場合は末尾に付加） |

```ts
import { createClient } from "static-db-builder/client"

const db = await createClient(search, { from: "https://data.example.com/" })
```

- GitHub Pages のように `/<リポジトリ名>/` 配下で公開する場合は `from: "/<リポジトリ名>/"` を指定します。
- Node.js などのサーバー環境では `"/"` ではなく `https://data.example.com/` のような絶対 URL を指定します。
- Cloudflare Workers の静的アセットから読む場合は `{ from: "https://assets.local/", fetch: (url) => env.ASSETS.fetch(url) }` と記述します。Cloudflare の Vite プラグイン使用時はこのホスト名で 403 になるため、[Cloudflare Workers の検索 API](../guides/apps.md#cloudflare-workers-の検索-api) の例のようにリクエスト URL を使ってください。

## サーバーでクラウドストレージから読む

`from` に `sdb.config.ts` の `host` と同じ `s3()`、`gcs()`、`r2()`、または `local(directory, { versioned: true })` を渡します。[認証情報](hosts.md#認証情報)を使ってアクセスするためバケットを公開する必要はありません。

```ts
import { createClient } from "static-db-builder/client"
import { gcs } from "static-db-builder/host/gcs"

const host = gcs({ bucket: "my-data" })
const db = await createClient(search, { from: host })
```

- ブラウザでは使用しないでください（認証情報がクライアントに露出します）。[AWS Lambda と Cloud Run](../guides/apps.md#aws-lambda-と-cloud-run-の検索-api) などサーバー側の Node.js 環境で使用します。
- `host` はリクエストハンドラの外で 1 回だけ生成してください。取得済みの認証情報を後続リクエストで再利用できます。
- 読み取りに失敗した場合は最大 3 回リトライし、それでも失敗すると `SDB_READ_FAILED` をスローします。

## Cloudflare Workers で R2 から読む

Worker の設定で R2 バケットを `BUCKET` などの名前でバインドし、`from` に渡します。バケットを公開する必要はありません。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { from: env.BUCKET })
```

## 読むバージョン

`db` は `createClient` を呼んだ時点で有効だったバージョンを読み続けます。データ更新後に新バージョンを読むには `createClient` を再度呼び出してください。

クラウドストレージ配信時、検索関数の設定や列構成を変更した場合はアプリの再デプロイも必要です。[検索や列を変えたとき](../guides/deploy.md#検索や列を変えたとき)を参照してください。

## リクエストの間でバージョンを再利用する

検索 API ではリクエストごとに `createClient` を呼びます。単一の `db` インスタンスを使い続けるとデータ更新後も旧バージョンを読み続けてしまうためです。

`memory` に共通の `Map` を渡すと、以前のクエリで確認したバージョン情報やメタデータを再利用でき、2 回目以降のオーバーヘッドを抑えられます。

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

利用時の注意点:

- `Map` はリクエストハンドラの外（モジュールスコープ）でインデックスごとに 1 つ作成します。
- テナントごとにインデックスを分けて独自の `files` や `fetch` を使う場合は、`Map` もテナントごとに分離してください。共有すると別テナントのデータを返すおそれがあります。
- `from` に `s3()` などを渡す場合はハンドラの外で 1 回だけ生成します。リクエストごとに生成すると `memory` が効きません。
- Cloudflare Workers では `createClient` が返す Promise を別リクエスト間で共有しないでください。別のリクエストで開始された I/O は待機できません。

新バージョンの確認は既定で 1 分ごと（`maxAge`）に行われます。

- `waitUntil` を渡さない場合、確認タイミングに当たったリクエストが確認完了まで待機します。`waitUntil` を渡すとキャッシュ済みバージョンで即座に応答し、裏側で更新して次回リクエストから新バージョンを使います。
- 確認に失敗した場合はキャッシュ済みバージョンを使い続け、`maxAge` 経過後に再確認します。

### Cloudflare Workers のキャッシュに保存する

Worker が再起動すると `memory` は空になります。`cache` を渡すと読み込んだファイルを Cloudflare の [Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) にも保存し、コールドスタート時の R2 読み取り回数を減らせます。

```ts
import { waitUntil } from "cloudflare:workers"

const db = await createClient(search, { from: env.BUCKET, memory, cache: caches.default, waitUntil })
```

- カスタムドメインが必要です（`*.workers.dev` では Cache API に保存されません）。
- `from` に R2 バインディングまたはクラウドストレージ（`s3()`、`gcs()`、`r2()`）を渡した場合に有効です。
- `ctx.waitUntil` を使う場合は `waitUntil: (work) => ctx.waitUntil(work)` とラップして渡してください（そのまま渡すとエラーになります）。

### バージョンを応答に含める

どのバージョンのデータで検索したかをレスポンスに含めるには、先に `loadManifest` で [manifest](#manifest) を取得し、`createClient` に渡します。

```ts
import { createClient, loadManifest } from "static-db-builder/client"

const options = { from: env.BUCKET, memory }
const manifest = await loadManifest(search, options)
const db = await createClient(search, { ...options, manifest })
```

## エラー

クエリや `createClient` が失敗すると `SdbError` がスローされます。エラーメッセージはリリースで変わる可能性があるため、必ず `code` で判定してください。

| `code` | 意味 | 対処 |
|---|---|---|
| `SDB_INVALID_ARGUMENT` | 引数の型不正、未定義オプション、または `range` など必須オプションの不足 | 呼び出し側のコードを修正する。ユーザー入力由来であれば 400 を返す |
| `SDB_MISSING_FILE` | インデックスファイルが見つからない | アップロード漏れを確認する。古いバージョンが削除された場合は `createClient` を再実行する |
| `SDB_INCOMPATIBLE_INDEX` | アプリとインデックスの設定または SDB バージョンが不整合 | 再ビルドし、インデックスとアプリを併せてデプロイする |
| `SDB_READ_FAILED` | サーバー到達不能、HTTP エラー、または不正なレスポンス | リトライする。継続する場合はファイル配信設定と欠損時の 404 応答を確認する |

```ts
try {
  return Response.json(await db.items.byId(id))
} catch (error) {
  if ((error as { code?: string }).code === "SDB_INVALID_ARGUMENT")
    return new Response("bad request", { status: 400 })
  throw error
}
```

- `message` にはバケット名やファイルパスが含まれる場合があるため、エンドユーザーに直接表示しないでください。
- 整数列は `byId("1")` ではなく `byId(1)` のように数値で検索します。URL パラメータは数値に変換してから渡してください。
- 通信失敗時は `SDB_READ_FAILED` の `cause` に元のエラーが格納されます。
- 独自の `files` や `range` が投げたエラーは `SdbError` に変換されず、そのままスローされます。
- 型 `SdbError` と `SdbErrorCode` は `static-db-builder/client` から import できます。

## manifest

manifest はインデックスの元データやファイル数などを記録したメタデータファイルです。`loadManifest(search, options)`（第 2 引数は `createClient` と同じ）で有効なバージョンの内容を取得でき、データ更新日時の表示などに使えます。

| 項目 | 説明 |
|---|---|
| `sourceVersion` | 元データのバージョン識別子 |
| `sourceCreatedAt` | 元データの作成日時文字列（CSV・Parquet では不明のため `null`） |
| `revision` | インデックスバージョンの SHA-256 ハッシュ（`sdb versions list` では先頭 8 文字を表示） |
| `files`、`bytes` | ファイル数と合計サイズ（バイト数） |
| `format` | manifest のフォーマットバージョン。[フォーマットバージョン](internals.md#フォーマットバージョン)を参照 |
| `engines` | クエリ実行時に SDB が使うエンジン固有のメタデータ（SDB の更新で変更される場合あり） |
