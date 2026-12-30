---
description: Built-in host plugins for deploying indexes, credential lookup, and host limits.
sidebar:
  order: 5
---

# Hosts

Configure `host` in `sdb.config.ts` to specify where your index will be served. SDB partitions index files to stay within that host's file-count and file-size limits.

| Target | Configuration | Deployment method |
|---|---|---|
| Static site public directory (e.g., GitHub Pages) | `local("./public/sdb")` (default) | Deploy with your app |
| Cloudflare Workers static assets | `workersAssets({ directory: "./public/sdb" })` | Deploy with your app |
| Server directory | `local("/srv/sdb", { versioned: true })` | `sdb deploy` |
| Cloud object storage | `s3()`, `gcs()`, `r2()` | `sdb deploy` |

## Cloud storage

| Service | Function | Environment variables |
|---|---|---|
| Amazon S3 | `s3({ region, bucket })` from `static-db-builder/host/s3` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN` (for temporary credentials) |
| Google Cloud Storage | `gcs({ bucket })` from `static-db-builder/host/gcs` | `GOOGLE_OAUTH_ACCESS_TOKEN` |
| Cloudflare R2 | `r2({ accountId, bucket })` from `static-db-builder/host/r2` | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` |
| S3-compatible services | `s3({ endpoint, region, bucket })` (requires conditional writes via `If-Match` / `If-None-Match`) | Same as S3 |

Additional options supported by cloud storage hosts:

| Option | Functions | Description |
|---|---|---|
| `prefix` | All | Key prefix inside the bucket (must end with `/`, e.g., `"items/"`). Defaults to bucket root |
| `endpoint` | `s3()`, `gcs()` | Custom API endpoint URL for S3/GCS-compatible services or local emulators. Defaults to the service's public endpoint |
| `jurisdiction` | `r2()` | Bucket jurisdiction (`"eu"` or `"fedramp"`) when the R2 bucket was created with jurisdictional restrictions |

See [Deployment and rollback](../guides/deploy.md) for setup and deployment workflows.

### Credentials

`sdb deploy`, `sdb versions`, and [server-side clients](client.md#read-from-cloud-storage-on-a-server) use the environment variables above. When those variables are unset, SDB automatically fetches and refreshes platform-attached credentials in these environments:

| Function | Environment | Identity used |
|---|---|---|
| `s3()` | Amazon ECS, and Amazon EKS with Pod Identity | Task role or Pod role |
| `gcs()` | Cloud Run and other Google Cloud environments with a metadata server | Attached service account |

On AWS Lambda, execution-role environment variables are injected automatically—no extra configuration is needed.

`s3()` does not read EC2 instance profiles, EKS IAM Roles for Service Accounts (IRSA), or `~/.aws` profiles. In those environments, set the environment variables as shown in [Use cloud storage](../guides/deploy.md#use-cloud-storage). SDB does not refresh temporary credentials supplied via environment variables, so rotate them before they expire.

## Limits

| Property | Description | `local()` | `workersAssets()` | `s3()`, `gcs()`, `r2()`, `local(..., { versioned: true })` |
|---|---|---|---|---|
| `delivery` | How the index is published | `"bundled"` (with the app) | `"bundled"` | `"versioned"` (independent versions with instant switching) |
| `maxFiles` | Max files per version | `95_000` | `100_000` (`5_000` reserved via `reserveFiles` for app assets) | `null` (unlimited) |
| `maxFile` | Max size of a single file | `25 MiB` | `25 MiB` | `1 GiB` |
| `range` | Supports HTTP Range requests | `false` | `false` | `true` |

- `local()` defaults to Cloudflare Workers static asset limits. Override limits for stricter hosts, e.g., `{ ...local(), maxFiles: 10_000 }`.
- On static hosts supporting HTTP Range requests (such as GitHub Pages), set `{ ...local(), range: true }` to enable engines like `sqlite()`, `sstable`, and `nearest()`.
- `s3()`, `gcs()`, and `r2()` set `maxFile` to `1 GiB` because `sdb deploy` uses single-request uploads. If you upload files yourself (for example with multipart uploads), use `objectStorage()` from `static-db-builder/host/object-storage`, which sets `maxFile` to `5 TiB − 5 GiB` and otherwise matches `s3()` (not usable with `sdb deploy`).
- Defaults follow [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [static asset limits](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/), and [R2 limits](https://developers.cloudflare.com/r2/platform/limits/). Override them if your plan or upload tool enforces a lower cap, e.g., `{ ...objectStorage(), maxFile: 100 * 1024 ** 2 }`.
- `maxFiles` applies to a single index version; SDB does not count files retained from older versions.

For other storage backends, write a [host plugin](plugins.md#host-plugins). When [declaring columns in code](internals.md#declare-columns-in-code), pass the host plugin to `destination.host`.
