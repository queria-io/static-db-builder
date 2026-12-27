---
description: Upload the index to cloud storage or a server with sdb deploy, and switch to the new version.
sidebar:
  order: 11
---

# Deploy and switch versions

How you publish the index depends on where you put it:

- In your app's public folder or in Cloudflare Workers static assets, you deploy the index from `sdb build` together with your app. The index changes version when you deploy the app.
- In cloud storage or a folder on a server, you use `sdb deploy`. This page covers that case.

`sdb deploy` builds the index, uploads it, checks it by reading it back from the host, and switches to the new version. [Hosts](../reference/hosts.md) lists how to write each host and its limits.

## Deploy the index with your app

`sdb build` writes `manifest.json` at a fixed path and the other files in a folder named after their content. Each build replaces the whole folder.

- Let browsers and the CDN check `manifest.json` again on each read, for example with `Cache-Control: no-cache`. The other files never change, so they can be cached for a long time.
- A client that was open before the deploy has the earlier manifest, and its searches fail with an error when the earlier files are gone. Create the client again, for example by reloading the page. Clients created after the deploy read the new files.

## Use cloud storage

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

Create the bucket first, and set credentials that can read, write, and list in environment variables. For Amazon S3, these are `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. The functions and environment variables for Google Cloud Storage, Cloudflare R2, and services with the S3 API are in [Cloud storage](../reference/hosts.md#cloud-storage). Do not write credentials in the config file. The generated code contains neither credentials nor the bucket name.

If you are signed in to the CLI of your cloud, you can set temporary credentials like this:

```sh
# AWS
eval "$(aws configure export-credentials --format env)"

# Google Cloud
export GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)"
```

- The bucket permissions for Amazon S3 are below. `sdb versions prune` also deletes files.

  For Amazon S3, this policy allows everything that `sdb deploy` and `prune` do. An app that only reads needs only `s3:GetObject` and `s3:ListBucket`.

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

- In places such as Cloud Run jobs and Amazon ECS, you do not have to set credentials. SDB uses the [permissions of the place where it runs](../reference/hosts.md#credentials).
- To put several indexes in one bucket, give each its own folder, as in `prefix: "items/"`.
- For an R2 bucket with a jurisdiction, write `jurisdiction: "eu"`.
- A file can be at most 1 GiB.
- Before uploading, SDB writes the index to `./.sdb/build` on your machine. Add `.sdb/` to `.gitignore`.

Your app reads the files from the same place. Pass the URL of the bucket, or of the CDN in front of it. If you set `prefix`, add it to the end of the URL.

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { from: "https://data.example.com/" })
```

- Make the files readable without authentication. If browsers read them from another domain, allow `GET` and the `Range` header in CORS.
- Set up a CDN separately from the storage service. SDB uploads the files in `current/` with `Cache-Control: no-cache`, and the others with a `Cache-Control` that allows caching for one year. Configure the CDN to follow it. You do not need to purge the CDN cache when you switch versions.

In Cloudflare Workers, you can read an R2 bucket without making it public. See [Client](../reference/client.md#read-from-r2-in-cloudflare-workers).

A client keeps reading the version that was in use when it was created.

## Use your own server

If you run storage with the S3 API yourself, set its URL in `endpoint` of `s3()`.

To serve a folder on a server, for example with nginx, add `versioned: true` to `local()`. `sdb deploy` writes the files of each version to that folder and switches versions in the same way as with cloud storage.

```ts
import { local } from "static-db-builder/host/local"

host: local("/srv/sdb", { versioned: true })
```

In your app, pass the public URL of `/srv/sdb` as `from`. Set `Cache-Control` on the server. Here is an example for nginx:

```nginx
location /sdb/ {
  alias /srv/sdb/;
  add_header Cache-Control "public, max-age=31536000, immutable";
}
location /sdb/current/ {
  alias /srv/sdb/current/;
  add_header Cache-Control "no-cache";
}
```

- Run `sdb deploy` on a machine that can write to this folder. If you build on another machine, deploy to a local folder and then send `builds/`, `versions/`, and `current/` in that order, for example with rsync. If you send `current/` first, apps will try to read files that have not arrived yet.
- Files whose names start with `.` are used while writing. Do not serve or copy them.
- `local()` without `versioned` is for an index that you deploy with your app. The version changes when you deploy the app.

## Upload and switch separately

| Command | What it does |
|---|---|
| `sdb deploy` | Builds, uploads, checks, and switches |
| `sdb versions upload` | Builds, uploads, and checks. The version in use does not change |
| `sdb versions deploy <id>` | Switches to an uploaded version. Also used to go back to an earlier version |
| `sdb versions compare <id> [<id>]` | Compares the searches of the version in use with another version, or of two versions. Needs [`check.compare`](check.md#compare-with-the-version-in-use). Changes nothing |
| `sdb versions list` | Lists the uploaded versions, newest first |
| `sdb versions prune --keep <n>` | Deletes earlier versions, except the newest `n` and the versions in use |

- If the upload or the check fails, SDB does not switch. Run the command again to send only the missing files.
- The check confirms the number of files and their total size, and runs the searches in `check` on the uploaded files. The comparison with the previous index runs before the upload.
- When `check` has `compare`, SDB compares the answers and the amount read with the version in use. If a limit is exceeded, it uploads the new version but does not switch. See [Compare with the version in use](check.md#compare-with-the-version-in-use).
- If another deploy switched versions after your build started, SDB stops without overwriting it.
- `<id>` looks like `327de512-dd37`. Versions with the same last four characters can be read by the same app.
- After you go back, the next `sdb deploy` publishes the current source data again. Stop scheduled deploys until the data is fixed.
- `sdb deploy` does not delete earlier versions. To delete them, run `sdb versions prune --keep 3` after a deploy. It keeps 3 versions for each combination of [searches and columns](#when-you-change-searches-or-columns), and the versions in use.
- An app keeps reading the version that was in use when it created its client. If you run `sdb deploy` and then `prune`, keep at least 2 versions, so that files that running apps still read are not deleted. The searches of `engine/parquet` throw when a file that they need was deleted.
- "Newest" is by upload time. If you went back to an earlier version, or uploaded several versions before switching, check with `sdb versions list` that `n` includes the version that was in use until now.
- Do not run `prune` at the same time as `sdb deploy`, `sdb versions upload`, or `sdb versions deploy`. If `prune` stops halfway, run it again to delete the rest. The credentials must also allow deleting files.
- If a file in `current/` is damaged, apps that use it cannot open the index. Run `sdb deploy` or `sdb versions deploy <id>` to write it again. Until then `prune` deletes nothing, because it cannot tell which versions are in use.

## When you change searches or columns

SDB records the version in use separately for each combination of search settings, column types, and file formats. `sdb build` writes the number of the combination in the generated code, and an app reads only the versions with its own number.

| What you changed | Deployed app | What to do |
|---|---|---|
| Only data | Reads the new index | `sdb deploy` |
| Search settings or column types | Keeps reading the previous index | `sdb build`, `sdb deploy`, then deploy the app with the new generated code |

`sdb deploy` stops before the upload when the number differs from the one in the generated code. This keeps a scheduled run from leaving the deployed app on earlier data. `sdb build` writes the new number, and an update of SDB can change it too. `sdb deploy` then tells you to deploy the app. Later runs of `sdb deploy` do not update the data that apps with the previous combination read.
