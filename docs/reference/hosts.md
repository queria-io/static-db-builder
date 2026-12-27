---
description: Plugins for the places that hold the index, and their limits.
sidebar:
  order: 5
---

# Hosts

`host` takes a plugin for the place that holds the files. SDB splits the files to fit the limits of the host.

| Place | Plugin | How to publish |
|---|---|---|
| Your app's public folder, such as on GitHub Pages | `local("./public/sdb")` (default) | Deploy with your app |
| Cloudflare Workers static assets | `workersAssets({ directory: "./public/sdb" })` | Deploy with your app |
| A folder on a server | `local("/srv/sdb", { versioned: true })` | `sdb deploy` |
| Cloud storage | `s3()`, `gcs()`, `r2()` | `sdb deploy` |

## Cloud storage

| Service | How to write it | Environment variables |
|---|---|---|
| Amazon S3 | `s3({ region, bucket })` from `static-db-builder/host/s3` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN` for temporary credentials |
| Google Cloud Storage | `gcs({ bucket })` from `static-db-builder/host/gcs` | `GOOGLE_OAUTH_ACCESS_TOKEN` |
| Cloudflare R2 | `r2({ accountId, bucket })` from `static-db-builder/host/r2` | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` |
| Services with the S3 API | `s3({ endpoint, region, bucket })`. The service must support writes with `If-Match` and `If-None-Match` | Same as S3 |

These functions also take the options below:

| Option | Functions | Description |
|---|---|---|
| `prefix` | All | Folder inside the bucket or container, as in `"items/"`. It must end with `/`. Default: the root |
| `endpoint` | `s3()`, `gcs()` | URL of the storage API, for compatible services, emulators, and private endpoints. Default: the public endpoint of the service |
| `jurisdiction` | `r2()` | `"eu"` or `"fedramp"`, for a bucket created in a jurisdiction |

[Deploy and switch versions](../guide/deploy.md) explains how to prepare and use them.

### Credentials

`sdb deploy`, `sdb versions`, and [apps that read from the host](client.md#read-from-cloud-storage-on-a-server) use the environment variables in the table above. When they are not set, SDB uses the permissions of the place where it runs, and renews them before they expire:

| Function | Where | Permissions |
|---|---|---|
| `s3()` | Amazon ECS, and Amazon EKS with Pod Identity | The role of the task or the pod. AWS Lambda sets the environment variables for its execution role |
| `gcs()` | Cloud Run and other places in Google Cloud with a metadata server | The service account |

`s3()` does not read the instance profile of Amazon EC2, IAM roles for service accounts of Amazon EKS, or the profiles in `~/.aws`. Set the environment variables there, as in [Use cloud storage](../guide/deploy.md#use-cloud-storage). SDB does not renew temporary credentials that you put in environment variables.

## Limits

| Setting | `local()` | `workersAssets()` | `objectStorage()` |
| --- | --- | --- | --- |
| `delivery` | `"bundled"` (deployed with the app) | `"bundled"` | `"versioned"` (the version in use can be switched) |
| `maxFiles` | 95,000 | 100,000, of which `reserveFiles` keeps 5,000 for other files | `null` (no limit) |
| `maxFile` | 25 MiB | 25 MiB | 5 TiB − 5 GiB |
| `range` | `false` | `false` | `true` |

- `s3()`, `gcs()`, and `r2()` have the same limits as `objectStorage()`, except that `maxFile` is 1 GiB.
- With `versioned: true`, `local()` has `delivery` `"versioned"`, `maxFiles` `null`, `maxFile` 1 GiB, and `range` `true`.
- Without it, the limits of `local()` match Cloudflare Workers static assets. If your static hosting has lower limits, override them, as in `{ ...local(), maxFiles: 10_000 }`.
- `objectStorage()` from `static-db-builder/host/object-storage` only describes object storage. It cannot upload, so `sdb deploy` does not work with it.
- The defaults come from the [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), the [static assets limits](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/), and the [R2 limits](https://developers.cloudflare.com/r2/platform/limits/). If your plan or upload method has a lower limit, override it, as in `{ ...objectStorage(), maxFile: 100 * 1024 ** 2 }`.
- `maxFiles` covers one version. Keep track of the total, including earlier versions, on the host yourself.

The limits that were applied appear in `limits` of the build result.

If you declare columns in code, write the same value in `destination.host`. To use another place, see [Host plugins](plugins.md#host-plugins).
