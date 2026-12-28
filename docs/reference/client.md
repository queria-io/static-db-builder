---
description: createClient, which opens an index in your app, and how it reads files.
sidebar:
  order: 3
---

# Client API

In your app, open the index with `createClient`, and search with the `db` it returns. The first argument is `search`, which `sdb build` generated.

```ts
import { createClient } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search)
await db.items.byId("001")
```

`static-db-builder/client` does not include DuckDB. Only the build uses DuckDB.

## Options

In the second argument of `createClient`, write where to read from, and other options.

- If the index is in `sdb/` at the root of the site, you do not need any.
- If it is somewhere else, write `from`.
- To read in your own way, write `files` and `range`.

| Option | Description |
|---|---|
| `from` | Where to read the index: a [URL](#read-over-http), a [host](#read-from-cloud-storage-on-a-server) such as `s3()`, or a [bucket bound to a Worker](#read-from-r2-in-cloudflare-workers) |
| `fetch(url, init)` | Function to use instead of the standard `fetch`, when `from` is a URL |
| `files(path)` | Reads a whole file. It takes a path such as `sdb/manifest.json` and returns the contents as an `ArrayBuffer`. It returns `null` if the file does not exist, and throws if the request fails |
| `range(path, offset, length)` | Reads part of a file. Searches such as `sqlite()` and `nearest()` need it |
| `baseURL` | URL of the folder with the index, for `pagefind()` in the browser. You can leave it out if `from` is a URL on the same site as the page. The browser runs the Pagefind code from there, so do not make the URL from user input |
| `onRead(path, bytes)` | Called each time a file is read, with its path and the number of bytes |
| `memory` | A `Map` that remembers what was read before. See [Reuse a version between requests](#reuse-a-version-between-requests) |
| `maxAge` | With `memory`, how often to check for a new version, in milliseconds. Default: `60_000` (one minute) |
| `cache` | A [cache](#keep-files-in-the-cache-of-cloudflare-workers) that keeps the files it read for one day, such as `caches.default` of Cloudflare Workers |
| `waitUntil(work)` | Function that continues work after the response. With it, you can respond before writing to `cache` and checking for a new version are finished |
| `manifest` | A [manifest](#manifest) that you read with `loadManifest`. The client reads that version |

## Read over HTTP

In `from`, pass the URL of the place that has the index.

| Where the index is | URL to pass |
|---|---|
| Published with your site | The URL of the place that has the `sdb/` folder |
| Uploaded with `sdb deploy` | The URL of the bucket or the CDN. If you set `prefix`, add it to the end |

```ts
import { createClient } from "static-db-builder/client"

const db = await createClient(search, { from: "https://data.example.com/" })
```

- For a site served at `/<repository>/`, such as GitHub Pages, write `from: "/<repository>/"`.
- On a server, such as in Node.js, write the URL from `https://`, as in `https://data.example.com/`, not `"/"`.
- To read from Cloudflare Workers static assets, write `{ from: "https://assets.local/", fetch: (url) => env.ASSETS.fetch(url) }`. With the Cloudflare Vite plugin, this host name gives a 403 error. Use the URL of the request, as in the example in [Search API on Cloudflare Workers](../guides/apps.md#search-api-on-cloudflare-workers).

## Read from cloud storage on a server

In `from`, pass the same `s3()`, `gcs()`, `r2()`, or `local(directory, { versioned: true })` as `host` in `sdb.config.ts`. It reads with [credentials](hosts.md#credentials), so the bucket does not have to be public.

```ts
import { createClient } from "static-db-builder/client"
import { gcs } from "static-db-builder/host/gcs"

const host = gcs({ bucket: "my-data" })
const db = await createClient(search, { from: host })
```

- Do not use this in a browser. Visitors of the site would get your credentials. Use it on a server with Node.js, such as [AWS Lambda and Cloud Run](../guides/apps.md#search-api-on-aws-lambda-and-cloud-run).
- Create `host` in the example once, outside the function that handles requests. Later requests can then use the credentials it already got.
- When a read fails, SDB tries up to three times, and waits up to 10 seconds each time. If it still fails, you get an `SDB_READ_FAILED` error.

## Read from R2 in Cloudflare Workers

In the settings of your Worker, bind the R2 bucket to the name `BUCKET`, and pass it as `from`. The bucket does not have to be public. When a read fails, SDB tries once more.

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { from: env.BUCKET })
```

## Which version is read

`db` keeps reading the version that was in use when you created it. To read a new version after you update the data, call `createClient` again.

With cloud storage, you also need to deploy the app when you change the search settings or the columns. See [When you change searches or columns](../guides/deploy.md#when-you-change-searches-or-columns).

## Reuse a version between requests

In a search API, call `createClient` for each request. If you keep using one `db`, it reads the previous version even after you update the data.

`createClient` reads files to find the version in use. When you pass a `Map` as `memory`, it uses what earlier requests read, so the wait is shorter from the second request on.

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

Follow these rules.

- Create one `Map` for each index, outside the function that handles requests.
- If each customer has a separate index and you write your own `files` or `fetch`, also use a separate `Map` for each customer. With one `Map`, a search can return the data of another customer.
- When you pass `s3()` or similar as `from`, create it once, outside the function. If you create it for each request, `memory` is not used.
- On Cloudflare Workers, do not use the promise that `createClient` returns in another request. A request cannot wait for a read that another request started.

SDB checks for a new version every minute. You can change this with `maxAge`.

- When it is time to check, the request that comes in waits until the check is done. With `waitUntil`, it does not wait. It responds with the previous version, and the next request uses the new one.
- If the check fails, SDB keeps using the previous version, and checks again after the time in `maxAge`.

### Keep files in the cache of Cloudflare Workers

When Cloudflare restarts your Worker, `memory` is empty. With `cache`, the files are also kept in the [Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) of Cloudflare, so the Worker does not have to read them from R2 again.

```ts
import { waitUntil } from "cloudflare:workers"

const db = await createClient(search, { from: env.BUCKET, memory, cache: caches.default, waitUntil })
```

- Use a custom domain. On `*.workers.dev`, the Cache API keeps nothing.
- It works when `from` is a bucket, or `s3()` or similar.
- The file that says which version is in use is not kept, so switching versions is not delayed.
- To use `waitUntil` of `ctx`, write `waitUntil: (work) => ctx.waitUntil(work)`. Passing `ctx.waitUntil` as it is causes an error.

### Include the version in a response

To tell in the response which version of the data you searched, read the [manifest](#manifest) first, and pass it to `createClient`.

```ts
const options = { from: env.BUCKET, memory }
const manifest = await loadManifest(search, options)
const db = await createClient(search, { ...options, manifest })
```

## Errors

When a search or `createClient` fails, it throws an `SdbError`. Use `code` to tell the kind of error. The message may change when you update SDB.

| `code` | Meaning | What to do |
|---|---|---|
| `SDB_INVALID_ARGUMENT` | A value has the wrong type, an option does not exist, or something required such as `range` is missing | Fix the code. For values that a user entered, return a 400 error |
| `SDB_MISSING_FILE` | A file of the index does not exist | Check that you uploaded it. If an old version was deleted, call `createClient` again |
| `SDB_INCOMPATIBLE_INDEX` | The app and the index were built with different settings or versions of SDB | Build again, and deploy the index and the app |
| `SDB_READ_FAILED` | The server could not be reached, or it returned an error or something that is not the index | Try again. If it continues, check that the server returns the files correctly, and returns 404 for files that do not exist |

```ts
try {
  return Response.json(await db.items.byId(id))
} catch (error) {
  if ((error as { code?: string }).code === "SDB_INVALID_ARGUMENT")
    return new Response("bad request", { status: 400 })
  throw error
}
```

- Do not show `message` to users. It may include the name of the bucket and the paths of files.
- Search an integer column with a number, as in `byId(1)`, not `byId("1")`. Values from a URL are text, so convert them first.
- When the network fails, `cause` of the `SDB_READ_FAILED` error has the original error.
- Errors that your own `files` and `range` throw reach you as they are, not as an `SdbError`.
- You can import the types `SdbError` and `SdbErrorCode` from `static-db-builder/client`.

## Manifest

The manifest is a file that says what the index was built from and how many files it has. `loadManifest(search)` returns the one of the version in use. The second argument is the same as for `createClient`. Use it, for example, to show when the data was updated.

| Field | Description |
|---|---|
| `sourceVersion` | Version of the source data |
| `sourceCreatedAt` | When the source data was created, as text. `null` for CSV and Parquet, which do not say |
| `revision` | SHA-256 of the version of the index. `sdb versions list` shows its first 8 characters |
| `files`, `bytes` | Number of files and their total size |
| `format` | Number of the manifest format. See [Format numbers](internals.md#format-numbers) |
| `engines` | Information that SDB uses to search. It may change when you update SDB |
