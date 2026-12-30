---
description: createClient for opening an index in your app, reading strategies, caching, errors, and manifests.
sidebar:
  order: 3
---

# Client API

Open an index in your app with `createClient` and run queries through the returned `db` handle. Pass the generated `search` object from `sdb build` as the first argument.

```ts
import { createClient } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search)
await db.items.byId("001")
```

`static-db-builder/client` does not bundle DuckDB; DuckDB is used only at build time.

## Options

Pass the storage location and runtime options in the second argument to `createClient`:

- Omit options if the index is served from `sdb/` at your site's root.
- Pass `from` if the index lives on another URL, cloud bucket, or Worker binding.
- Pass `files` (and `range`, when required) to supply a custom transport.

| Option | Description |
|---|---|
| `from` | Index location: a [URL](#read-over-http), a [cloud host](#read-from-cloud-storage-on-a-server) such as `s3()`, or a [Worker R2 binding](#read-from-r2-in-cloudflare-workers) |
| `fetch(url, init)` | Custom `fetch` implementation used when `from` is a URL |
| `files(path, signal?)` | Reads an entire file (such as `sdb/manifest.json`) as an `ArrayBuffer`. Must return `null` when missing and throw on transport errors |
| `range(path, offset, length)` | Reads a byte range of a file. Required by range-based engines such as `sqlite()`, `sstable`, `nearest()`, and `pmtiles()` |
| `baseURL` | Base URL of the index directory for `pagefind()` in browsers. Optional when `from` is same-origin. Because the browser executes Pagefind code from this URL, never construct it from user input |
| `onRead(path, bytes, { start, end, offset })` | Callback invoked on each read with the file path, the bytes transferred, and the start and end times in milliseconds. `offset` is the first byte of a range read. See [Searches are slow or read too much](../guides/troubleshooting.md#searches-are-slow-or-read-too-much) |
| `memory` | A `Map` caching version metadata and reads across requests. See [Reuse a version between requests](#reuse-a-version-between-requests) |
| `maxAge` | Version revalidation interval in milliseconds when using `memory`. Default: `60_000` (1 minute) |
| `cache` | A [Cache API store](#keep-files-in-the-cache-of-cloudflare-workers) such as Cloudflare Workers' `caches.default` that caches read files for one day |
| `waitUntil(work)` | Schedules background work after returning a response, allowing `cache` writes and version checks to finish asynchronously |
| `manifest` | A [manifest](#manifest) preloaded with `loadManifest`; pins the client to that version |

To stop a transfer when a search is cancelled, forward `init.signal` in a custom `fetch` or pass the optional second argument of `files` to your transport. `onRead` reports completed reads and excludes partial transfers that were cancelled.

## Read over HTTP

Pass the base URL hosting the index in `from`:

| Deployment | URL to pass |
|---|---|
| Bundled with your site | Base URL containing the `sdb/` directory |
| Uploaded via `sdb deploy` | Bucket or CDN base URL (include `prefix` if configured) |

```ts
import { createClient } from "static-db-builder/client"

const db = await createClient(search, { from: "https://data.example.com/" })
```

- For subpath deployments such as GitHub Pages (`/<repository>/`), pass `from: "/<repository>/"`.
- On servers (such as Node.js), pass an absolute URL starting with `https://` rather than `"/"`.
- For Cloudflare Workers static assets, pass `{ from: "https://assets.local/", fetch: (url) => env.ASSETS.fetch(url) }`. When using the Cloudflare Vite plugin, that placeholder host returns 403—use the incoming request URL instead, as shown in [Search API on Cloudflare Workers](../guides/apps.md#search-api-on-cloudflare-workers).

## Read from cloud storage on a server

Pass the same `s3()`, `gcs()`, `r2()`, or `local(directory, { versioned: true })` host used in `sdb.config.ts` to `from`. Reads authenticate with your [credentials](hosts.md#credentials), so the bucket can stay private.

```ts
import { createClient } from "static-db-builder/client"
import { gcs } from "static-db-builder/host/gcs"

const host = gcs({ bucket: "my-data" })
const db = await createClient(search, { from: host })
```

- Never use this in browsers, as it would expose credentials. Use it in server-side Node.js environments such as [AWS Lambda and Cloud Run](../guides/apps.md#search-api-on-aws-lambda-and-cloud-run).
- Instantiate `host` once outside the request handler so fetched credentials and connections are reused.
- Failed reads are retried up to three times before throwing `SDB_READ_FAILED`.

## Read from R2 in Cloudflare Workers

Bind your R2 bucket (for example, as `BUCKET`) in your Worker configuration and pass it to `from`. The bucket does not need to be public.

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { from: env.BUCKET })
```

## Which version is read

A `db` client stays pinned to the version that was active when `createClient` ran. Call `createClient` again to pick up newly deployed versions.

When hosting on cloud storage, changing search definitions or columns also requires deploying an updated app. See [When you change searches or columns](../guides/deploy.md#when-you-change-searches-or-columns).

## Reuse a version between requests

In a search API, call `createClient` per request rather than keeping a single long-lived `db` instance, which would continue reading an old version after data updates.

Passing a shared `Map` in `memory` caches the active version and fetched index metadata across requests so subsequent calls avoid redundant lookups:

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

Guidelines for `memory`:

- Create one `Map` per index at module scope (outside the request handler).
- For multi-tenant apps with custom `files` or `fetch`, use a separate `Map` per tenant to prevent cross-tenant data leakage.
- When passing `s3()`, `gcs()`, or `r2()` in `from`, instantiate the host once outside the handler; recreating it per request bypasses `memory`.
- On Cloudflare Workers, never share the promise returned by `createClient` across requests, because one request cannot await I/O started by another.

Version checks run every 60 seconds by default (`maxAge`).

- Without `waitUntil`, the request that triggers revalidation waits for the check to finish. With `waitUntil`, it serves immediately using the cached version and updates in the background for subsequent requests.
- If a revalidation check fails, SDB continues serving the cached version and retries after `maxAge`.

### Keep files in the cache of Cloudflare Workers

When Cloudflare restarts a Worker isolate, `memory` is cleared. Pass `cache` to also persist fetched files in Cloudflare's [Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) so cold starts avoid re-reading from R2:

```ts
import { waitUntil } from "cloudflare:workers"

const db = await createClient(search, { from: env.BUCKET, memory, cache: caches.default, waitUntil })
```

- Requires a custom domain; the Cache API is a no-op on `*.workers.dev`.
- Supported when `from` is an R2 binding or a cloud host (`s3()`, `gcs()`, `r2()`).
- If using `ctx.waitUntil`, wrap it as `waitUntil: (work) => ctx.waitUntil(work)` so `this` remains bound.

### Include the version in a response

To expose the active data version in your API response, fetch the [manifest](#manifest) first with `loadManifest` and pass it into `createClient`:

```ts
import { createClient, loadManifest } from "static-db-builder/client"

const options = { from: env.BUCKET, memory }
const manifest = await loadManifest(search, options)
const db = await createClient(search, { ...options, manifest })
```

## Errors

Failed `createClient` calls and queries throw an `SdbError`. Branch on `code` rather than `message`, as message text may change across releases.

| `code` | Meaning | Recommended action |
|---|---|---|
| `SDB_INVALID_ARGUMENT` | Wrong argument type, unknown option, or missing required option (such as `range`) | Fix caller code, or return HTTP 400 for invalid user input |
| `SDB_MISSING_FILE` | An expected index file was not found | Verify upload completeness, or call `createClient` again if an old version was pruned |
| `SDB_INCOMPATIBLE_INDEX` | App and index were built with incompatible settings or SDB versions | Rebuild and redeploy both the index and the app |
| `SDB_READ_FAILED` | Network failure, non-OK HTTP status, or unexpected response payload | Retry; if persistent, verify file serving and that missing files return HTTP 404 |

```ts
try {
  return Response.json(await db.items.byId(id))
} catch (error) {
  if ((error as { code?: string }).code === "SDB_INVALID_ARGUMENT")
    return new Response("bad request", { status: 400 })
  throw error
}
```

- Do not expose `error.message` to end users; it may contain bucket names or internal file paths.
- Query integer columns with numbers (`byId(1)`), not strings (`byId("1")`); parse URL parameters before querying.
- On network errors, `SDB_READ_FAILED` attaches the underlying error to `cause`.
- Errors thrown by custom `files` or `range` callbacks propagate unchanged rather than being wrapped in `SdbError`.
- Import the `SdbError` and `SdbErrorCode` types from `static-db-builder/client`.

## Manifest

The manifest describes the active index build, source version, and file counts. Call `loadManifest(search, options)`—using the same options as `createClient`—to inspect metadata such as when the data was last updated.

| Field | Description |
|---|---|
| `sourceVersion` | Version identifier of the source data |
| `sourceCreatedAt` | Source creation timestamp string, or `null` for CSV and Parquet |
| `revision` | SHA-256 revision hash of the index build (`sdb versions list` displays the first 8 characters) |
| `files`, `bytes` | File count and total byte size |
| `format` | Manifest format version. See [Format versions](internals.md#format-versions) |
| `engines` | Engine-specific metadata used at query time; structure may change across SDB releases |
