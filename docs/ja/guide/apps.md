---
description: React のページや、Cloudflare Workers、Node.js、AWS Lambda、Cloud Run で動く API から検索を呼び出す方法。
sidebar:
  order: 7
---

# アプリへの組み込み

React のページから検索する方法と、検索の API を作る方法を説明します。例では、[はじめに](../getting-started.md)で作ったプロジェクトを使います。

ブラウザだけで検索するサイトに、API は必要ありません。API を作るのは、モバイルアプリやほかのサイトからも検索したいときや、データをダウンロードされたくないときです。

## React

クライアントを、専用のファイルで 1 回だけ作ります。クライアントは読んだデータの一部を覚えているので、すべてのコンポーネントで同じものを使います。

```ts
// src/db.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

export const db = await createClient(search)
```

次のコンポーネントは、入力に合わせて先頭の 20 件を表示します。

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

`current` は、前の入力の結果が遅れて届いたときに、その結果を表示しないための変数です。

ページをサーバーで描画するフレームワークでは、検索をブラウザだけで実行してください。`src/db.ts` は、`useEffect` の中で `import("./db.ts")` と書いて読み込みます。

## Cloudflare Workers の検索 API

次の Worker は、ページとインデックスを配信し、`/api/search` で検索結果を返します。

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

`.gitignore` に `.cloudflare/` を追加してから、インデックスを作り、手元で Worker を動かします。

```sh
npx sdb build
npx cf dev
```

表示されたアドレスの `/api/search?text=lamp` を開くと、検索結果が表示されます。

```text
[{"id":1962,"title":"Anywhere Lamp","artist":"Greta Von Nessen","department":"Architecture & Design"}, …]
```

公開するときは、`npx sdb build` でインデックスを作り直してから、`npx cf deploy` を実行します。

- この例では、インデックスを誰でもダウンロードできます。公開したくないときは、R2 のバケットに置いて [Worker から読みます](../reference/client.md#cloudflare-workers-で-r2-から読む)。
- Cloudflare には、一緒に公開できるファイルの数とサイズに上限があります。`sdb.config.ts` に `host: workersAssets()` と書くと、上限を超えるときにビルドが止まります。これは有料プランの上限です。無料プランでは `{ ...workersAssets(), maxFiles: 20_000 }` と書きます。[上限](../reference/hosts.md#上限)
- この Worker は、リクエストのたびに `manifest.json` も読みます。毎回読まないようにする方法は、[リクエストの間でバージョンを再利用する](../reference/client.md#リクエストの間でバージョンを再利用する)にあります。

## Node.js の検索 API

次のサーバーは、`/srv/sdb` に置いたインデックスを検索します。`sdb.config.ts` にも同じ `host` を書き、`sdb deploy` でインデックスを置きます。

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
    const db = await createClient(search, { from: host, memory })
    response.end(JSON.stringify(await db.items.byId(searchParams.get("id") ?? "")))
  } catch (error) {
    console.error(error)
    response.writeHead(500).end()
  }
}).listen(3000)
```

`sdb deploy` でデータを更新すると、サーバーは 1 分以内に新しいデータを読み始めます。再起動は必要ありません。[前のバージョンに戻した](deploy.md#アップロードと切り替えを分ける)ときも同じです。この時間は [`maxAge`](../reference/client.md#リクエストの間でバージョンを再利用する) で変えられます。

データを更新するたびにサーバーを再起動する場合は、`versioned` を付けない普通のフォルダを使えます。フォルダからファイルを読む関数を、`files` に渡します。ページを開かずに検索結果を見たいときも、同じコードをスクリプトとして実行できます。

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

最初の 6 件のデータでは、次のように表示されます。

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

[`sdb deploy`](deploy.md) でインデックスをクラウドのストレージに置き、関数から検索します。関数は自分の権限でバケットを読むので、バケットは非公開のまま使えます。認証情報を保存する必要もありません。

`sdb.config.ts` は、[クラウドのストレージに置く](deploy.md#クラウドのストレージに置く)の例を使います。次のファイルは、設定と同じバケットのインデックスを開きます。データを更新すると、1 分以内に新しいデータを読み始めます。

```ts
// db.ts
import { createClient } from "static-db-builder/client"
import { s3 } from "static-db-builder/host/s3"
import { search } from "./sdb.generated.ts"

const host = s3({ region: "ap-northeast-1", bucket: "my-data" })
const memory = new Map()
export const open = () => createClient(search, { from: host, memory })
```

Google Cloud Storage では、`s3()` の代わりに `gcs()` を使います。

次に、関数から検索を呼び出します。AWS Lambda では次のように書きます。

```ts
// AWS Lambda（関数 URL）
import { open } from "./db.ts"

export async function handler(event: { queryStringParameters?: { id?: string } }) {
  const db = await open()
  const rows = await db.items.byId(event.queryStringParameters?.id ?? "")
  return { statusCode: 200, body: JSON.stringify(rows) }
}
```

Cloud Run では次のように書きます。

```ts
// Cloud Run
import { createServer } from "node:http"
import { open } from "./db.ts"

createServer(async (request, response) => {
  try {
    const { searchParams } = new URL(request.url ?? "/", "http://localhost")
    const db = await open()
    response.end(JSON.stringify(await db.items.byId(searchParams.get("id") ?? "")))
  } catch (error) {
    console.error(error)
    response.writeHead(500).end()
  }
}).listen(Number(process.env.PORT ?? 8080))
```

最後に、バケットを読む権限を付けます。

| 関数 | 権限 |
|---|---|
| AWS Lambda | 実行ロールに、ファイルの `s3:GetObject` とバケットの `s3:ListBucket` |
| Cloud Run | サービスアカウントに、バケットの Storage オブジェクト閲覧者（`roles/storage.objectViewer`） |

- 関数とバケットは、同じリージョンに置いてください。離れていると、検索のたびにファイルを待つ時間が長くなります。
- `s3:ListBucket` がないと、S3 は存在しないファイルにも 403 を返します。このとき SDB は、ファイルがないのか、権限がないのかを判定できません。
- esbuild でコードを 1 つのファイルにまとめるときは、ビルドだけで使う DuckDB を外します。`esbuild handler.ts --bundle --platform=node --format=esm --external:@duckdb/* --outfile=handler.mjs` のように書きます。`pagefind()` を使う場合は、`--external:pagefind` も付けます。
