---
description: Publish an index with your site or in cloud storage, update data independently, and roll back to an earlier version.
sidebar:
  order: 11
---

# Deployment and rollback

There are two main ways to publish an SDB index:

| Method | Best for | How to publish |
|---|---|---|
| [With your app](#deploy-the-index-with-your-app) | Getting started or small indexes | Run `sdb build`, then deploy the app |
| [In cloud storage](#use-cloud-storage) | Updating data independently, fast rollbacks, or large indexes | Run `sdb deploy` |

`sdb deploy` can also publish to [a directory on your own server](#use-your-own-server).

## Deploy the index with your app

`sdb build` writes the index to your site's public folder (`public/sdb/` by default), so deploying your app publishes the index alongside it. Anyone who can access your site can download the published index files.

If your host lets you configure HTTP cache headers, set `Cache-Control: no-cache` on `manifest.json` so browsers always check for updates. All other index files are immutable and can be cached aggressively.

Pages opened before a deploy continue reading the previous index files. If a new deploy removes those files, searches on open tabs fail until the user reloads the page.

### Hosting under a subpath

If your site is served from a subpath such as `https://<user>.github.io/<repository>/`, configure both the client base path and the bundler base path:

- Pass Vite's base URL to `createClient`: `createClient(search, { from: import.meta.env.BASE_URL })`.
- Build with the subpath flag: `vite build --base=/<repository>/`.

## Use cloud storage

To publish to cloud storage, configure `host` in `sdb.config.ts`. This example uses Amazon S3:

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { exact } from "static-db-builder/engine/parquet"
import { s3 } from "static-db-builder/host/s3"

export default {
  source: csv("./items.csv"),
  indexes: { items: { byId: exact("id") } },
  host: s3({ region: "ap-northeast-1", bucket: "my-data" }),
}
```

See [Cloud storage](../reference/hosts.md#cloud-storage) for Google Cloud Storage, Cloudflare R2, and other S3-compatible providers.

### 1. Prepare the bucket and credentials

Create the bucket first, then supply credentials via environment variables such as `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`—never commit secrets to `sdb.config.ts`. If you are signed in to your cloud CLI, you can export temporary credentials:

```sh
# AWS
eval "$(aws configure export-credentials --format env)"

# Google Cloud
export GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)"
```

Grant these permissions to the deployment credentials:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::my-data" },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::my-data/*"
    }
  ]
}
```

`s3:DeleteObject` is required only for `sdb versions prune`. Read-only apps need only `s3:GetObject` and `s3:ListBucket`. In managed environments such as Cloud Run jobs or Amazon ECS, SDB automatically uses the [environment's attached role or service account](../reference/hosts.md#credentials).

### 2. Deploy

```sh
npx sdb deploy
```

`sdb deploy` runs four steps in order. If any step fails, the live published version remains unchanged:

1. Build the index.
2. Upload the new files to storage.
3. Run the queries configured in [`check`](check.md) against the uploaded files.
4. Switch the live pointer to the new version.

### 3. Read it from your app

For browser access, make the bucket (or a CDN in front of it) publicly readable and pass its URL as `from`:

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { from: "https://data.example.com/" })
```

If the app and bucket are on different origins, allow `GET` requests and the `Range` header in the bucket's CORS configuration.

To keep the bucket private, query it from a server-side API on [Cloudflare Workers](../reference/client.md#read-from-r2-in-cloudflare-workers) or [AWS Lambda and Cloud Run](apps.md#search-api-on-aws-lambda-and-cloud-run).

### Other settings

- **Multiple indexes in one bucket**: Set `prefix` on `host` (for example `prefix: "items/"`) and append the same prefix to the `from` URL.
- **CDN caching**: Configure your CDN to honor origin `Cache-Control` headers. Files under `current/` use `no-cache`, while versioned files are immutable and cached for one year—no manual cache purge is needed on version switches.
- **Local staging folder**: Before uploading, SDB builds the index in `.sdb/build`. Add `.sdb/` to `.gitignore`.

## Use your own server

To deploy versioned indexes into a directory served by a web server such as nginx, enable `versioned: true` on `local()`:

```ts
import { local } from "static-db-builder/host/local"

host: local("/srv/sdb", { versioned: true })
```

`sdb deploy` writes versioned files into that directory and updates the live pointer. Pass the directory's public URL to `from` in your app, and configure caching and dotfile protection on the server:

```nginx
location /sdb/ {
  alias /srv/sdb/;
  add_header Cache-Control "public, max-age=31536000, immutable";
}
location /sdb/current/ {
  alias /srv/sdb/current/;
  add_header Cache-Control "no-cache";
}
location ~ /\. {
  deny all;
}
```

- **Temporary dotfiles**: SDB uses files starting with `.` during atomic writes. Keep them blocked from public access as shown above.
- **Building on another machine**: Run `sdb deploy` to a local staging directory, then sync `builds/`, `versions/`, and `current/` in that exact order (for example with `rsync`). Uploading `current/` first would point clients to files that have not arrived yet.
- **Self-hosted S3-compatible storage**: Pass your service's URL to the `endpoint` option of `s3()`.

## Rollback

Every `sdb deploy` creates a new immutable version while leaving previous versions intact, so you can immediately roll back if bad data is published:

```sh
npx sdb versions list
npx sdb versions deploy <id>
```

`sdb versions list` shows uploaded versions from newest to oldest. Pick a previous ID (such as `327de512-dd37`) and switch live traffic back to it with `sdb versions deploy <id>`.

After rolling back, pause any [scheduled deploys](schedule.md) until the underlying source data is fixed—otherwise the next `sdb deploy` will publish the broken data again.

## Upload and switch separately

To inspect or validate a new version before exposing it to users, upload it without switching traffic using `sdb versions upload`, then promote it with `sdb versions deploy <id>`:

| Command | Action |
|---|---|
| `sdb deploy` | Build, upload, verify, and switch live traffic |
| `sdb versions upload` | Build, upload, and verify without switching |
| `sdb versions deploy <id>` | Switch live traffic to an uploaded version |
| `sdb versions list` | List uploaded versions (newest first) |
| `sdb versions compare <id> [<id>]` | Compare search results between the live version and another version, or between two versions (requires [`check.compare`](check.md#compare-with-the-version-in-use)) |
| `sdb versions prune --keep <n>` | Delete old versions |

- If an upload is interrupted, re-run the same command to resume; only missing files are uploaded.
- If another deploy switches versions while your build is running, SDB aborts without overwriting the live pointer.
- When `check.compare` detects changes exceeding your thresholds, SDB uploads the version without switching. See [Compare with the version in use](check.md#compare-with-the-version-in-use).

### Delete old versions

`sdb deploy` never deletes previous versions automatically. Run `sdb versions prune --keep 3` after deploying to retain the three newest versions plus the currently active version and remove the rest.

- **Keep at least two versions**: Running apps continue reading the version active when their client was initialized. Deleting files still in use causes search errors on open pages.
- **Newest means upload time**: If you recently rolled back or uploaded multiple unpromoted versions, verify with `sdb versions list` that the version you need will be retained before pruning.
- **Avoid concurrent runs**: Do not run `prune` alongside `sdb deploy` or other `sdb versions` commands.
- **Resuming**: If pruning is interrupted, run the command again to finish cleaning up remaining files.

## When you change searches or columns

When only source data changes, running `sdb deploy` is enough—the live app picks up the new version automatically. When you modify search definitions or column types, you must also redeploy the app:

| Change | Steps |
|---|---|
| Data only | `sdb deploy` |
| Search settings or column types | `sdb build`, `sdb deploy`, then deploy the app |

Running `sdb build` first regenerates `sdb.generated.ts` with the updated schema and search contract. `sdb deploy` then publishes the new index under that new contract while leaving the previous contract's pointer intact, so the live app continues working without downtime until you deploy the updated app bundle.

- Deploy the updated app promptly; until then, live users continue reading data from the previous contract.
- Upgrading SDB can occasionally require an app redeploy as well; the CLI will notify you when it does.
- Because `sdb versions prune --keep 3` keeps three versions per schema/search contract, it retains three versions from before the change and three from after it, protecting whichever contract the live app is still reading.
