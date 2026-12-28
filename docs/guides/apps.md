---
description: Call the searches from a React page, or from an API on Cloudflare Workers, Node.js, AWS Lambda, or Cloud Run.
sidebar:
  order: 7
---

# App integration

This guide shows how to search from a React page, and how to make a search API. The examples use the project from [Getting started](../getting-started.md).

A site that searches in the browser needs no API. Make one when a mobile app or another site also needs the search, or when you do not want people to download the data.

## React

Create the client once, in a file of its own. The client keeps some of the data it reads, so use the same one in every component.

```ts
// src/db.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

export const db = await createClient(search)
```

This component shows the first 20 results while the user types.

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
      <input type="search" aria-label="Title" value={text} onChange={(event) => setText(event.target.value)} />
      <ul>
        {artworks.map(({ id, title, artist }) => (
          <li key={id}>{title}, {artist}</li>
        ))}
      </ul>
    </>
  )
}
```

`current` keeps the results of an earlier text from appearing when they arrive late.

If your framework renders pages on a server, run the search only in the browser. Load `src/db.ts` inside `useEffect`, with `import("./db.ts")`.

## Search API on Cloudflare Workers

This Worker serves the page and the index, and returns search results at `/api/search`.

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

Add `.cloudflare/` to `.gitignore`. Then build the index and run the Worker on your machine.

```sh
npx sdb build
npx cf dev
```

Open `/api/search?text=lamp` at the address it prints to see the results.

```text
[{"id":1962,"title":"Anywhere Lamp","artist":"Greta Von Nessen","department":"Architecture & Design"}, …]
```

To publish, run `npx sdb build` to build the index again, and then `npx cf deploy`.

- In this example, anyone can download the index. To keep it private, put it in an R2 bucket and [read it from the Worker](../reference/client.md#read-from-r2-in-cloudflare-workers).
- Cloudflare limits the number and the size of the files you publish with a Worker. With `host: workersAssets()` in `sdb.config.ts`, the build stops when the index is over the limit. This is the limit of the paid plan. For the free plan, write `{ ...workersAssets(), maxFiles: 20_000 }`. See [Limits](../reference/hosts.md#limits).
- This Worker also reads `manifest.json` for each request. To avoid that, see [Reuse a version between requests](../reference/client.md#reuse-a-version-between-requests).

## Search API on Node.js

This server searches an index in `/srv/sdb`. Write the same `host` in `sdb.config.ts`, and put the index there with `sdb deploy`.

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

When you update the data with `sdb deploy`, the server starts to read the new data within one minute. You do not need to restart it. The same applies when you [go back to an earlier version](deploy.md#upload-and-switch-separately). To change the time, set [`maxAge`](../reference/client.md#reuse-a-version-between-requests).

If you restart the server for each update, you can use a plain folder without `versioned`. Pass `files`, a function that reads a file from the folder. The same code works in a script, for example to look at a result without opening the page.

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

With the first six artworks, it prints this.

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

## Search API on AWS Lambda and Cloud Run

Put the index in cloud storage with [`sdb deploy`](deploy.md), and search it from a function. The function reads the bucket with its own permissions, so the bucket can stay private and you do not store credentials.

The `sdb.config.ts` is the one in [Use cloud storage](deploy.md#use-cloud-storage). This file opens the index in the same bucket as the config. When you update the data, it starts to read the new data within one minute.

```ts
// db.ts
import { createClient } from "static-db-builder/client"
import { s3 } from "static-db-builder/host/s3"
import { search } from "./sdb.generated.ts"

const host = s3({ region: "ap-northeast-1", bucket: "my-data" })
const memory = new Map()
export const open = () => createClient(search, { from: host, memory })
```

For Google Cloud Storage, use `gcs()` instead of `s3()`.

Then call the searches from the function. On AWS Lambda:

```ts
// AWS Lambda, with a function URL
import { open } from "./db.ts"

export async function handler(event: { queryStringParameters?: { id?: string } }) {
  const db = await open()
  const rows = await db.items.byId(event.queryStringParameters?.id ?? "")
  return { statusCode: 200, body: JSON.stringify(rows) }
}
```

On Cloud Run:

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

Finally, give the function permission to read the bucket.

| Function | Permission |
|---|---|
| AWS Lambda | `s3:GetObject` on the files and `s3:ListBucket` on the bucket, for the execution role |
| Cloud Run | Storage Object Viewer (`roles/storage.objectViewer`) on the bucket, for the service account |

- Put the function and the bucket in the same region. When they are far apart, each search waits longer for its files.
- Without `s3:ListBucket`, S3 also answers 403 for a file that does not exist. SDB then cannot tell a missing file from a missing permission.
- If you put the code in one file with esbuild, leave out DuckDB, which only the build uses. Write `esbuild handler.ts --bundle --platform=node --format=esm --external:@duckdb/* --outfile=handler.mjs`. If you use `pagefind()`, also add `--external:pagefind`.
