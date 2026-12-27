---
description: Call the searches from a React component, or from a search API on Cloudflare Workers or Node.js.
sidebar:
  order: 5
---

# Search from your app

A search is an async function, so you can call it from any framework. The examples use the project from [Getting started](../getting-started.md).

## React

Create the client once, in a module of its own, so that every component shares it and what it keeps, such as the term dictionary of `contains`. The files with the rows of `exact` and `contains` are read for each search. In a browser, they usually come from its cache.

```ts
// src/db.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

export const db = await createClient(search)
```

The component below shows the first 20 results while the user types.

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

- `current` drops the result of an earlier text that arrives after a later one.
- `src/db.ts` reads the index in the browser. When you render on a server, call the search only in the browser, as `useEffect` does, and load `db.ts` there with `import("./db.ts")`.

## Search API on Cloudflare Workers

You can put an API in front of the index, for example for a mobile app or for other sites. This Worker serves the page and the index as static assets, and answers `/api/search`.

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

Add `.cloudflare/` to `.gitignore`, build the index, and start the Worker on your machine.

```sh
npx sdb build
npx cf dev
```

Open `/api/search?text=lamp` at the address it prints.

```text
[{"id":1962,"title":"Anywhere Lamp","artist":"Greta Von Nessen","department":"Architecture & Design"}, …]
```

`npx cf deploy` builds the page and the Worker and publishes them. Run `npx sdb build` before it, so that the index is up to date.

- The index is part of the static assets, so anyone can download it. To keep it private, put it in an R2 bucket and [read it through a binding](../reference/client.md#read-from-r2-in-cloudflare-workers).
- Cloudflare limits the number and the size of static assets. Set `host: workersAssets()` so that the build stops when the index does not fit. It uses the limit of the paid plan. For the free plan, write `{ ...workersAssets(), maxFiles: 20_000 }`. See [Limits](../reference/hosts.md#limits).
- The Worker reads `manifest.json` for each request. To read it once, see [Reuse a version between requests](../reference/client.md#reuse-a-version-between-requests).

## Search API on Node.js

To update the data without restarting the server, put the index in a folder with versions. Write the same `host` in `sdb.config.ts`, and run `sdb deploy` to publish.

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

- The server starts to read a new version within one minute of the switch. The same applies when you [go back to an earlier version](deploy.md#upload-and-switch-separately). To change the time, set [`maxAge`](../reference/client.md#reuse-a-version-between-requests).
- If you restart the server for each update anyway, a plain folder is enough. Read it with `files`, as `try.ts` in [Getting started](../getting-started.md#5-search-from-nodejs) does.

## Search API on AWS Lambda and Cloud Run

Put the index in cloud storage with [`sdb deploy`](deploy.md), and search it from a function. The bucket can stay private, because the function reads it with its own permissions. You do not have to store credentials.

These examples use the config in [Use cloud storage](deploy.md#use-cloud-storage). `from` takes the same host as `sdb.config.ts`. This file opens the index, and starts to read a new version within one minute of the switch:

```ts
// db.ts
import { createClient } from "static-db-builder/client"
import { s3 } from "static-db-builder/host/s3"
import { search } from "./sdb.generated.ts"

const host = s3({ region: "ap-northeast-1", bucket: "my-data" })
const memory = new Map()
export const open = () => createClient(search, { from: host, memory })
```

For Google Cloud Storage, use `gcs()` instead of `s3()`. Then call the searches in the function:

```ts
// AWS Lambda, with a function URL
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

Give the function permission to read the bucket:

| Function | Permission |
|---|---|
| AWS Lambda | `s3:GetObject` on the files and `s3:ListBucket` on the bucket, for the execution role |
| Cloud Run | Storage Object Viewer (`roles/storage.objectViewer`) on the bucket, for the service account |

- To put the code in one file with esbuild, leave DuckDB out: `esbuild handler.ts --bundle --platform=node --format=esm --external:@duckdb/* --outfile=handler.mjs`. Only the build uses DuckDB, so the function runs without it. If you use `pagefind()`, add `--external:pagefind` as well.
- Without `s3:ListBucket`, S3 answers 403 for a file that does not exist, so SDB cannot tell it from a missing permission.
- Place the function and the bucket in the same region. A search waits for one or more reads.
- We ran the examples for AWS Lambda and Cloud Run on the real services, with private buckets in Amazon S3 and Google Cloud Storage.
