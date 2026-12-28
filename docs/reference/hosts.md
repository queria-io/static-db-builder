---
description: The places where you can put the index, and their limits.
sidebar:
  order: 5
---

# Hosts

In `host` of the config, write where to put the index. SDB splits the files so that they stay within the limits of that place on the number and size of files.

| Place | How to write it | How to publish |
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
| `prefix` | All | Folder inside the bucket, as in `"items/"`. It must end with `/`. By default, the index goes to the top of the bucket |
| `endpoint` | `s3()`, `gcs()` | URL of the storage API. Write it to use another service with the same API, or an emulator. Default: the public URL of the service |
| `jurisdiction` | `r2()` | Write `"eu"` or `"fedramp"` for a bucket that you created in a jurisdiction |

[Deploy and switch versions](../guide/deploy.md) explains how to prepare and use them.

### Credentials

`sdb deploy`, `sdb versions`, and [apps that read from the host](client.md#read-from-cloud-storage-on-a-server) use the environment variables in the table above. When they are not set, SDB uses the permissions attached to these environments, and renews them before they expire:

| Function | Where | Permissions |
|---|---|---|
| `s3()` | Amazon ECS, and Amazon EKS with Pod Identity | The role of the task or the pod |
| `gcs()` | Cloud Run and other places in Google Cloud with a metadata server | The service account |

On AWS Lambda, the environment variables of the execution role are set automatically, so there is nothing to prepare.

`s3()` does not read the instance profile of Amazon EC2, IAM roles for service accounts of Amazon EKS, or the profiles in `~/.aws`. Set the environment variables there, as in [Use cloud storage](../guide/deploy.md#use-cloud-storage). SDB does not renew temporary credentials in environment variables, so set new ones before they expire.

## Limits

| Description | Setting | `local()` | `workersAssets()` | `s3()`, `gcs()`, `r2()`, and `local()` with `versioned: true` |
| --- | --- | --- | --- | --- |
| How the index is published | `delivery` | `"bundled"` (with the app) | `"bundled"` | `"versioned"` (apart from the app, and you can switch the version in use) |
| Most files | `maxFiles` | 95,000 | 100,000. 5,000 of them (`reserveFiles`) are kept for the other files of your app | `null` (no limit) |
| Largest file | `maxFile` | 25 MiB | 25 MiB | 1 GiB |
| Can serve part of a file | `range` | `false` | `false` | `true` |

- The limits of `local()` are those of Cloudflare Workers static assets. If the service you use has lower limits, change them, as in `{ ...local(), maxFiles: 10_000 }`.
- On static hosting that can serve part of a file, such as GitHub Pages, you can write `{ ...local(), range: true }`. Searches such as `sqlite()` and `nearest()` then work.
- Use `objectStorage()` from `static-db-builder/host/object-storage` when you upload the files yourself. Its `maxFile` is 5 TiB − 5 GiB, and the rest is the same as `s3()`. It does not work with `sdb deploy`.
- The values above come from the [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), the [static assets limits](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/), and the [R2 limits](https://developers.cloudflare.com/r2/platform/limits/). If your plan or upload method has a lower limit, change it, as in `{ ...objectStorage(), maxFile: 100 * 1024 ** 2 }`.
- `maxFiles` is the number of files in one version. SDB does not check the total with earlier versions.

To put the index in a place that is not in the table, write a [host plugin](plugins.md#host-plugins). When you [declare columns in code](internals.md#declare-columns-in-code), write the value of `host` in `destination.host`.
