---
description: React のコンポーネントや、Cloudflare Workers・Node.js の検索 API から検索を呼び出す例。
sidebar:
  order: 7
---

# アプリから検索する

検索は非同期の関数なので、どのフレームワークからでも呼び出せます。例では、[はじめに](../getting-started.md)で作ったプロジェクトを使います。

## React

クライアントは専用のモジュールで 1 回だけ作ります。すべてのコンポーネントが、クライアントと読み込み済みのファイルを共有します。

```ts
// src/db.ts
import { createClient, httpFiles } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

export const db = await createClient(search, { files: httpFiles("/") })
```

次のコンポーネントは、入力に合わせて先頭の 20 件を表示します。

```tsx
// src/search.tsx
import { useEffect, useState } from "react"
import { db } from "./db.ts"
import type { Rows } from "./sdb.generated.ts"

const find = async (text: string) => (text.length < 2 ? [] : db.artworks.search(text))

export const Search = () => {
  const [text, setText] = useState("")
  const [artworks, setArtworks] = useState<Rows["artworks"][]>([])

  useEffect(() => {
    let current = true
    find(text.trim()).then((found) => current && setArtworks(found.slice(0, 20)))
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

- `current` は、前の入力の結果が後から届いたときに、その結果を捨てるためのものです。
- `src/db.ts` はブラウザでインデックスを読みます。サーバーで描画するときは、`useEffect` の中のようにブラウザだけで検索を呼び出し、`db.ts` もそこで `import("./db.ts")` を使って読み込みます。

## Cloudflare Workers の検索 API

モバイルアプリやほかのサイトから使えるように、インデックスの前に API を置けます。次の Worker は、ページとインデックスを静的アセットとして配信し、`/api/search` に応答します。

```sh
npm install -D cf @cloudflare/vite-plugin@2
```

```ts
// worker/index.ts
import { createClient, httpFiles } from "static-db-builder/client"
import { search } from "../src/sdb.generated.ts"

type Env = { ASSETS: { fetch(url: string): Promise<Response> } }

export default {
  async fetch(request: Request, env: Env) {
    const { origin, pathname, searchParams } = new URL(request.url)
    if (pathname !== "/api/search") return new Response("Not found", { status: 404 })

    const text = searchParams.get("text")?.trim() ?? ""
    const department = searchParams.get("department")
    if (text.length < 2) return Response.json({ error: "text needs at least 2 characters" }, { status: 400 })

    const files = httpFiles(`${origin}/`, (url) => env.ASSETS.fetch(String(url)))
    const db = await createClient(search, { files })
    const artworks = await db.artworks.search(text, department ? { where: { department } } : {})
    return Response.json(artworks.slice(0, 20))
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

`.gitignore` に `.cloudflare/` を追加し、インデックスを作って、ローカルで Worker を動かします。

```sh
npx sdb build
npx cf dev
```

表示されたアドレスの `/api/search?text=lamp` を開きます。

```text
[{"id":1962,"title":"Anywhere Lamp","artist":"Greta Von Nessen","department":"Architecture & Design"}, …]
```

`npx cf deploy` は、ページと Worker をビルドして公開します。インデックスを最新にするため、その前に `npx sdb build` を実行します。

- インデックスは静的アセットに含まれるので、誰でもダウンロードできます。公開したくないときは R2 のバケットに置き、[バインディングで読みます](../reference/client.md#cloudflare-workers-で-r2-から読む)。
- Cloudflare には、静的アセットの数とサイズに上限があります。`host: workersAssets()` を設定すると、インデックスが上限に収まらないときにビルドが止まります。有料プランの上限を使うので、無料プランでは `{ ...workersAssets(), maxFiles: 20_000 }` と書きます。[上限](../reference/hosts.md#上限)を参照してください。
- この Worker は、リクエストのたびに `manifest.json` を読みます。1 回だけ読む方法は[リクエストの間でバージョンを再利用する](../reference/client.md#リクエストの間でバージョンを再利用する)にあります。

## Node.js の検索 API

サーバーでは、[はじめに](../getting-started.md#5-nodejs-から検索する)の `try.ts` のように、`files` でディスクのインデックスを読めます。サーバーの起動時にクライアントを 1 回作り、リクエストの処理の中で検索を呼び出します。インデックスを入れ替えたら、サーバーを再起動します。

## AWS Lambda・Cloud Run・Azure Functions の検索 API

[`sdb deploy`](deploy.md) でインデックスをクラウドのストレージに置き、関数から検索します。関数は自分の権限でバケットを読むので、バケットを公開する必要も、認証情報を保存する必要もありません。

`hostFiles` には、`sdb.config.ts` と同じデプロイ先を渡します。次のファイルはインデックスを開きます。バージョンを切り替えると、1 分以内に新しいバージョンを読み始めます。

```ts
// db.ts
import { createClient, hostFiles, loadManifest, type Manifest } from "static-db-builder/client"
import { s3 } from "static-db-builder/host/s3"
import { search } from "./sdb.generated.ts"

const reader = hostFiles(s3({ region: "ap-northeast-1", bucket: "my-data" }))
const memory = new Map<string, unknown>()
let loaded: { manifest: Manifest; at: number } | undefined

export async function open() {
  if (!loaded || Date.now() - loaded.at > 60_000)
    loaded = { manifest: await loadManifest(search.destination, reader.files), at: Date.now() }
  return createClient(search, { ...reader, manifest: loaded.manifest, memory })
}
```

Google Cloud Storage では `s3()` の代わりに `gcs()` を、Azure Blob Storage では `azureBlob()` を使います。続いて、関数の中で検索を呼び出します。

```ts
// AWS Lambda（関数 URL）
import { open } from "./db.ts"

export async function handler(event: { queryStringParameters?: { id?: string } }) {
  const db = await open()
  const rows = await db.items.byId(event.queryStringParameters?.id ?? "")
  return { statusCode: 200, body: JSON.stringify(rows) }
}
```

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

```ts
// Azure Functions
import { app } from "@azure/functions"
import { open } from "./db.ts"

app.http("search", {
  methods: ["GET"],
  handler: async (request) => {
    const db = await open()
    return { jsonBody: await db.items.byId(request.query.get("id") ?? "") }
  },
})
```

関数に、バケットを読む権限を付けます。

| 関数 | 権限 |
|---|---|
| AWS Lambda | 実行ロールに、ファイルの `s3:GetObject` とバケットの `s3:ListBucket` |
| Cloud Run | サービスアカウントに、バケットの Storage オブジェクト閲覧者（`roles/storage.objectViewer`） |
| Azure Functions | マネージド ID を有効にし、コンテナーのストレージ BLOB データ閲覧者を付ける |

- esbuild でコードを 1 つのファイルにまとめる場合は、`esbuild handler.ts --bundle --platform=node --format=esm --external:@duckdb/* --outfile=handler.mjs` のように DuckDB を外します。DuckDB はビルドだけで使うので、関数には必要ありません。`pagefind()` を使う場合は、`--external:pagefind` も付けます。
- `s3:ListBucket` がないと、S3 は存在しないファイルにも 403 を返します。SDB は、ファイルがないのか権限がないのかを区別できません。
- Azure でユーザー割り当てのマネージド ID を使う場合は、`AZURE_CLIENT_ID` にクライアント ID を設定します。
- 関数とバケットは同じリージョンに置いてください。検索のたびに、1 回以上の読み込みを待つためです。
- AWS Lambda と Cloud Run の例は、Amazon S3 と Google Cloud Storage の非公開のバケットを使って、実際のサービスで動かしました。Azure Functions の例は、実際のサービスではまだ動かしていません。テストでは、同じ形で応答するローカルのサーバーを使っています。
