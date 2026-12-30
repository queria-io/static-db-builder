---
description: React のページ、ローカルの Node.js スクリプト、または Cloudflare Workers・Node.js・AWS Lambda・Cloud Run の検索 API から検索を呼び出す方法。
sidebar:
  order: 10
---

# アプリへの組み込み

このガイドでは、React ページから検索を呼び出す方法、Node.js でローカルのインデックスを試す方法、および検索 API を構築する方法を説明します。例ではすべて、[はじめに](../getting-started.md)で作成した `artworks` プロジェクトを使用します。

ブラウザだけで検索するサイトに API サーバーは不要です。モバイルアプリや別サイトからも検索したい場合や、インデックスのファイルを非公開にしたい場合に API を構築してください。

## 既存のアプリに組み込む

既存のプロジェクトに SDB を組み込む手順は次のとおりです。

1. `npm install static-db-builder` を実行し、`package.json` に `"type": "module"` があることを確認します。
2. データファイルと `sdb.config.ts` を配置し、`npx sdb build` を実行します。
3. `package.json` のビルドコマンドの先頭に `sdb build &&` を追加します。
4. `public/sdb/` と `.sdb/` を `.gitignore` に追加します。

生成された `search` を読み込み、`createClient` で検索を呼び出します。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)
const artworks = await db.artworks.search("lamp")
```

## React

クライアントは専用ファイルで 1 回だけ生成します。クライアントは読み込んだデータをキャッシュしているため、すべてのコンポーネントで同じインスタンスを共有します。

```ts
// src/db.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

export const db = await createClient(search)
```

次のコンポーネントは、入力に応じて一致する作品を先頭 20 件まで表示します。

```tsx
// src/search.tsx
import { useEffect, useState } from "react"
import { db } from "./db.ts"
import type { Rows } from "./sdb.generated.ts"

const find = async (text: string) => (text.length < 2 ? [] : db.artworks.search(text, { limit: 20 }))

export const Search = () => {
  const [text, setText] = useState("")
  const [artworks, setArtworks] = useState<Rows["artworks"][]>([])

  useEffect(() => {
    let current = true
    find(text.trim()).then((found) => current && setArtworks(found))
    return () => {
      current = false
    }
  }, [text])

  return (
    <>
      <input type="search" aria-label="題名" value={text} onChange={(event) => setText(event.target.value)} />
      <ul>
        {artworks.map(({ id, title, artist }) => (
          <li key={id}>{title}, {artist}</li>
        ))}
      </ul>
    </>
  )
}
```

`current` フラグにより、古いクエリの結果が遅れて到着したときに新しい結果が上書きされるのを防ぎます。

サーバーサイドレンダリングを使うフレームワークでは、検索をブラウザのみで実行してください。`src/db.ts` は `useEffect` 内で `import("./db.ts")` を使って読み込みます。

## Cloudflare Workers の検索 API

次の Worker は静的アセットとしてページとインデックスを配信しつつ、`/api/search` で検索結果を返します。Cloudflare Workers 向けの `cf` CLI と Cloudflare Vite プラグインを使用します。

```sh
npm install -D cf @cloudflare/vite-plugin@2
```

```ts
// worker/index.ts
import { createClient } from "static-db-builder/client"
import { search } from "../src/sdb.generated.ts"

type Env = { ASSETS: { fetch(url: string): Promise<Response> } }

export default {
  async fetch(request: Request, env: Env) {
    const { origin, pathname, searchParams } = new URL(request.url)
    if (pathname !== "/api/search") return new Response("Not found", { status: 404 })

    const text = searchParams.get("text")?.trim() ?? ""
    const department = searchParams.get("department")
    if (text.length < 2) return Response.json({ error: "text needs at least 2 characters" }, { status: 400 })

    const db = await createClient(search, { from: origin, fetch: (url) => env.ASSETS.fetch(url) })
    const artworks = await db.artworks.search(text, { limit: 20, ...(department && { where: { department } }) })
    return Response.json(artworks)
  },
}
```

```ts
// cloudflare.config.ts
import { bindings, defineConfig } from "cf/config"

export default defineConfig({
  worker: {
    name: "art-search",
    entrypoint: "./worker/index.ts",
    compatibilityDate: "2026-12-01",
    env: { ASSETS: bindings.assets() },
  },
})
```

```ts
// vite.config.ts
import { cloudflare } from "@cloudflare/vite-plugin"

export default { plugins: [cloudflare()] }
```

`.gitignore` に `.cloudflare/` を追加してから、インデックスをビルドしてローカルで Worker を起動します。

```sh
npx sdb build
npx cf dev
```

表示された URL の `/api/search?text=lamp` を開くと、検索結果の JSON が返ります。

```text
[{"id":1962,"title":"Anywhere Lamp","artist":"Greta Von Nessen","department":"Architecture & Design"}, …]
```

公開するときは `npx sdb build` でインデックスを再ビルドしてから `npx cf deploy` を実行します。

- この構成ではインデックスファイルが公開されます。非公開にしたい場合は R2 バケットに配置し、[Worker から読み込んでください](../reference/client.md#cloudflare-workers-で-r2-から読む)。
- Cloudflare には Worker と一緒に公開できるファイル数とサイズの上限があります。`sdb.config.ts` に `host: workersAssets()` を設定しておくと、上限を超える場合にビルドエラーになります。プランごとの上限や上書き方法は[上限](../reference/hosts.md#上限)を参照してください。
- この Worker はリクエストごとに `manifest.json` を読み込みます。リクエスト間でキャッシュする方法は[リクエストの間でバージョンを再利用する](../reference/client.md#リクエストの間でバージョンを再利用する)を参照してください。
- [`nodejs_compat`](https://developers.cloudflare.com/workers/runtime-apis/nodejs/) を有効にすると、圧縮されたインデックスファイルの展開に JavaScript 版ではなくランタイムのネイティブ Zstandard デコーダーが使われ、CPU 時間を削減できます。

## Node.js の検索 API

次の HTTP サーバーは `/srv/sdb` にデプロイしたバージョン付きインデックスを検索します。`sdb.config.ts` にも同じ `host` を設定し、`sdb deploy` で更新を反映します。

```ts
// server.ts
import { createServer } from "node:http"
import { createClient } from "static-db-builder/client"
import { local } from "static-db-builder/host/local"
import { search } from "./src/sdb.generated.ts"

const host = local("/srv/sdb", { versioned: true })
const memory = new Map()

createServer(async (request, response) => {
  try {
    const { searchParams } = new URL(request.url ?? "/", "http://localhost")
    const rawId = searchParams.get("id")?.trim()
    const id = rawId ? Number(rawId) : NaN
    if (!Number.isInteger(id)) {
      response.writeHead(400).end("Invalid id")
      return
    }
    const db = await createClient(search, { from: host, memory })
    response.end(JSON.stringify(await db.artworks.byId(id)))
  } catch (error) {
    console.error(error)
    response.writeHead(500).end()
  }
}).listen(3000)
```

`sdb deploy` でデータを更新すると、サーバーを再起動しなくても 1 分以内に新しいバージョンに切り替わります。[前のバージョンにロールバック](deploy.md#ロールバック)した場合も同様です。確認間隔は [`maxAge`](../reference/client.md#リクエストの間でバージョンを再利用する) で変更できます。

データ更新のたびにサーバーを再起動する構成であれば、`versioned` を付けない通常のフォルダを次節の `files` 関数で読み込むこともできます。

## Node.js でローカルのインデックスを試す

ブラウザや Web サーバーを起動せずに `public/` 内のローカルインデックスへクエリを試すには、`createClient` に `files` 関数を渡します。

```ts
// try.ts
import { readFile } from "node:fs/promises"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

const files = (path: string) =>
  readFile(`public/${path}`).then((data) => new Uint8Array(data).buffer, () => null)
const db = await createClient(search, { files })

const all = await db.artworks.search("lamp")
const sculptures = await db.artworks.search("lamp", { where: { department: "Painting & Sculpture" } })

console.log(all.map((artwork) => artwork.title))
console.log(sculptures.map((artwork) => artwork.title))
console.log(await db.artworks.byId(79802))
```

```sh
node try.ts
```

「はじめに」の 6 件のデータでは、次のように出力されます。

```text
[ 'Anywhere Lamp', 'Ceiling Lamp', 'Cat Lamp' ]
[ 'Cat Lamp' ]
[
  {
    id: 79802,
    title: 'The Starry Night',
    artist: 'Vincent van Gogh',
    department: 'Painting & Sculpture'
  }
]
```

## AWS Lambda と Cloud Run の検索 API

[`sdb deploy`](deploy.md) でインデックスをクラウドストレージに公開し、サーバーレス関数やコンテナから検索します。実行環境の IAM ロールやサービスアカウントの権限でバケットを読むため、バケットを非公開のまま運用でき、認証情報をコードに埋め込む必要もありません。

`sdb.config.ts` は[クラウドストレージに置く](deploy.md#クラウドストレージに置く)の構成を使い、同じバケットを参照する共通モジュールを用意します。データをデプロイすると 1 分以内に新しいバージョンが反映されます。

```ts
// db.ts
import { createClient } from "static-db-builder/client"
import { s3 } from "static-db-builder/host/s3"
import { search } from "./src/sdb.generated.ts"

const host = s3({ region: "ap-northeast-1", bucket: "my-data" })
const memory = new Map()
export const open = () => createClient(search, { from: host, memory })
```

Google Cloud Storage を使う場合は `s3()` の代わりに `gcs()` を指定します。

ハンドラーから `open()` を呼び出します。AWS Lambda（関数 URL）の例は次のとおりです。

```ts
// handler.ts
import { open } from "./db.ts"

export async function handler(event: { queryStringParameters?: { id?: string } }) {
  const rawId = event.queryStringParameters?.id?.trim()
  const id = rawId ? Number(rawId) : NaN
  if (!Number.isInteger(id)) return { statusCode: 400, body: "Invalid id" }
  const db = await open()
  const rows = await db.artworks.byId(id)
  return { statusCode: 200, body: JSON.stringify(rows) }
}
```

Cloud Run の例は次のとおりです。

```ts
// server.ts
import { createServer } from "node:http"
import { open } from "./db.ts"

createServer(async (request, response) => {
  try {
    const { searchParams } = new URL(request.url ?? "/", "http://localhost")
    const rawId = searchParams.get("id")?.trim()
    const id = rawId ? Number(rawId) : NaN
    if (!Number.isInteger(id)) {
      response.writeHead(400).end("Invalid id")
      return
    }
    const db = await open()
    response.end(JSON.stringify(await db.artworks.byId(id)))
  } catch (error) {
    console.error(error)
    response.writeHead(500).end()
  }
}).listen(Number(process.env.PORT ?? 8080))
```

最後に、実行環境へバケットの読み取り権限を付与します。

| サービス | 必要な権限 |
|---|---|
| AWS Lambda | 実行ロールにオブジェクトの `s3:GetObject` とバケットの `s3:ListBucket` |
| Cloud Run | サービスアカウントにバケットの Storage オブジェクト閲覧者（`roles/storage.objectViewer`） |

- **リージョン**: 読み取りの待ち時間を抑えるため、関数とバケットは同じリージョンに配置してください。
- **S3 の権限**: `s3:ListBucket` がない場合、S3 は存在しないファイルにも 404 ではなく 403 を返すため、ファイル欠落と権限エラーを区別できなくなります。
- **esbuild でのバンドル**: ビルド時のみ必要なネイティブパッケージを外部指定します（`--external:@duckdb/*`、`pagefind()` 利用時は `--external:pagefind` も追加）。例: `esbuild handler.ts --bundle --platform=node --format=esm --external:@duckdb/* --outfile=handler.mjs`
