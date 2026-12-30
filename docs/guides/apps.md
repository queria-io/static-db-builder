---
description: Call searches from a React page, a local Node.js script, or a search API on Cloudflare Workers, Node.js, AWS Lambda, or Cloud Run.
sidebar:
  order: 10
---

# App integration

This guide shows how to call SDB searches from a React page, run queries locally in Node.js, or expose a search API. All examples build on the `artworks` project from [Getting started](../getting-started.md).

A site that searches in the browser does not need an API server. Build an API when a mobile app or another site also needs the search, or when you want to keep the raw index files private.

## Add SDB to an existing app

To add SDB search to an existing project:

1. Run `npm install static-db-builder` and confirm `package.json` includes `"type": "module"`.
2. Add your data file and `sdb.config.ts`, then run `npx sdb build`.
3. Prefix your app's build script in `package.json` with `sdb build &&`.
4. Add `public/sdb/` and `.sdb/` to `.gitignore`.

Then import the generated `search` module and query it from your app:

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)
const artworks = await db.artworks.search("lamp")
```

## React

Create the client once in a dedicated module. Because the client caches data it reads, share the same instance across every component.

```ts
// src/db.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

export const db = await createClient(search)
```

This component displays the first 20 matching artworks as the user types:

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

The `current` flag prevents results from an earlier query from overwriting newer results if they arrive out of order.

If your framework server-renders pages, run searches only in the browser by loading `src/db.ts` inside `useEffect` with `import("./db.ts")`.

## Search API on Cloudflare Workers

This Worker serves both the site and the index via static assets, and returns search results from `/api/search`. It uses `cf`, the CLI for Cloudflare Workers, alongside the Cloudflare Vite plugin.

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

Add `.cloudflare/` to `.gitignore`, then build the index and start the local Worker:

```sh
npx sdb build
npx cf dev
```

Open `/api/search?text=lamp` at the printed URL to see the JSON response:

```text
[{"id":1962,"title":"Anywhere Lamp","artist":"Greta Von Nessen","department":"Architecture & Design"}, …]
```

To publish, rebuild the index with `npx sdb build` and run `npx cf deploy`.

- In this setup, the index files are served publicly. To keep them private, store the index in an R2 bucket and [read it from the Worker](../reference/client.md#read-from-r2-in-cloudflare-workers).
- Cloudflare limits the file count and size of static assets published with a Worker. Set `host: workersAssets()` in `sdb.config.ts` so `sdb build` fails early if the index exceeds those limits. See [Limits](../reference/hosts.md#limits) for plan-specific limits and overrides.
- This Worker reads `manifest.json` on every request. To cache the manifest across requests, see [Reuse a version between requests](../reference/client.md#reuse-a-version-between-requests).
- Enabling [`nodejs_compat`](https://developers.cloudflare.com/workers/runtime-apis/nodejs/) lets SDB use the runtime's native Zstandard decoder instead of the JavaScript fallback, reducing CPU time for compressed index files.

## Search API on Node.js

This HTTP server queries a versioned index stored in `/srv/sdb`. Configure the same `host` in `sdb.config.ts` and publish updates with `sdb deploy`.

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

When you publish new data with `sdb deploy`, the server picks up the new version within one minute without restarting. The same holds when you [roll back to an earlier version](deploy.md#rollback). Adjust the check interval with [`maxAge`](../reference/client.md#reuse-a-version-between-requests).

If you always restart the server after updating data, you can read a plain unversioned folder by passing a `files` reader as shown below.

## Try a search locally in Node.js

To test queries against a local index in `public/` without starting a browser or web server, pass a `files` function to `createClient`:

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

With the six sample artworks from Getting started, it prints:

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

Publish the index to cloud storage with [`sdb deploy`](deploy.md) and query it from a serverless function or container. Because the runtime reads the bucket using its attached IAM role or service account, the bucket can stay private with no embedded credentials.

Use the `sdb.config.ts` setup from [Use cloud storage](deploy.md#use-cloud-storage), then create a shared helper module pointing to the same bucket. Updates deployed to storage take effect within one minute.

```ts
// db.ts
import { createClient } from "static-db-builder/client"
import { s3 } from "static-db-builder/host/s3"
import { search } from "./src/sdb.generated.ts"

const host = s3({ region: "ap-northeast-1", bucket: "my-data" })
const memory = new Map()
export const open = () => createClient(search, { from: host, memory })
```

For Google Cloud Storage, swap `s3()` for `gcs()`.

Call `open()` from your handler. On AWS Lambda (with a Function URL):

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

On Cloud Run:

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

Grant the runtime read access to the bucket:

| Service | Required permission |
|---|---|
| AWS Lambda | `s3:GetObject` on bucket objects and `s3:ListBucket` on the bucket for the execution role |
| Cloud Run | Storage Object Viewer (`roles/storage.objectViewer`) on the bucket for the service account |

- **Region**: Deploy the function and the bucket in the same region to minimize read latency.
- **S3 permissions**: Without `s3:ListBucket`, S3 returns 403 for missing files instead of 404, preventing SDB from distinguishing missing files from permission errors.
- **Bundling with esbuild**: Mark build-only native packages as external (`--external:@duckdb/*`, plus `--external:pagefind` if you use `pagefind()`): `esbuild handler.ts --bundle --platform=node --format=esm --external:@duckdb/* --outfile=handler.mjs`.
