---
description: Publish the index with your site or in cloud storage, update the data, and go back to an earlier version.
sidebar:
  order: 7
---

# Deploy and switch versions

There are two ways to publish the index.

| Method | When to use it | How to publish |
|---|---|---|
| [With your app](#deploy-the-index-with-your-app) | To try SDB for the first time, or when the index is small | Run `sdb build`, then deploy the app |
| [In cloud storage](#use-cloud-storage) | To update only the data, to go back to an earlier version, or when the index is large | Run `sdb deploy` |

`sdb deploy` can also publish to [a folder on your own server](#use-your-own-server).

## Deploy the index with your app

`sdb build` writes the index to the public folder of your site. When you deploy the app, the index is published with it.

If you can set caching on your server, add `Cache-Control: no-cache` to `manifest.json`. Browsers then check for a new index each time. The other files never change, so they can be cached for a long time.

Pages that were open before the deploy try to read the previous index. If its files are gone, their searches fail, so ask users to reload the page.

## Use cloud storage

This example uses Amazon S3. Write the bucket in `host` in `sdb.config.ts`.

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

[Cloud storage](../reference/hosts.md#cloud-storage) shows what to write for Google Cloud Storage, Cloudflare R2, and services with the S3 API.

### 1. Prepare the bucket and the credentials

Create the bucket first. Put the credentials in the environment variables `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. Do not write them in the config file. If you are signed in to the CLI of your cloud, these commands set temporary credentials.

```sh
# AWS
eval "$(aws configure export-credentials --format env)"

# Google Cloud
export GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)"
```

The credentials need these permissions.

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

`s3:DeleteObject` is for `sdb versions prune`, which deletes old versions. An app that only searches needs `s3:GetObject` and `s3:ListBucket`. In places such as Cloud Run jobs and Amazon ECS, SDB uses the [permissions of that environment](../reference/hosts.md#credentials), so you do not need the environment variables.

### 2. Deploy

```sh
npx sdb deploy
```

`sdb deploy` runs these steps in order. If one of them fails, the published data does not change.

1. Build the index
2. Upload it to the storage
3. Run the searches in [`check`](check.md) on the uploaded files
4. Switch to the new version

### 3. Read it from your app

Make the bucket public so that browsers can read it, and pass its URL as `from`. If you use a CDN, pass the URL of the CDN.

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search, { from: "https://data.example.com/" })
```

If the page and the bucket are on different domains, allow `GET` and the `Range` header in the CORS settings of the bucket.

You can also keep the bucket private and read it from an API on [Cloudflare Workers](../reference/client.md#read-from-r2-in-cloudflare-workers), or on [AWS Lambda or Cloud Run](apps.md#search-api-on-aws-lambda-and-cloud-run).

### Other settings

- To put several indexes in one bucket, set a folder in `host`, as in `prefix: "items/"`. Also add `items/` to the end of the URL in `from`.
- Configure the CDN to follow the `Cache-Control` of the files. You do not need to purge the cache when you switch versions. The files in `current/` have `no-cache`, and the others can be cached for one year.
- For an R2 bucket with a jurisdiction, write `jurisdiction: "eu"`.
- A file can be at most 1 GiB.
- Before the upload, SDB writes the index to `.sdb/build` on your machine. Add `.sdb/` to `.gitignore`.

## Use your own server

To put the index in a folder that a server such as nginx serves, add `versioned: true` to `local()`.

```ts
import { local } from "static-db-builder/host/local"

host: local("/srv/sdb", { versioned: true })
```

`sdb deploy` writes the files to this folder and switches to the new version. Pass the public URL of the folder as `from` in your app. Set caching on the server like this:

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

- Files whose names start with `.` are used while writing. Do not serve them.
- If you build on another machine, run `sdb deploy` to a folder there, and send `builds/`, `versions/`, and `current/` in that order, for example with rsync. If you send `current/` first, apps try to read files that have not arrived yet.
- If you run storage with the S3 API yourself, write its URL in `endpoint` of `s3()`.

## Upload and switch separately

Each `sdb deploy` makes a new version. The earlier versions stay, so you can go back after you publish wrong data.

```sh
npx sdb versions list
npx sdb versions deploy <id>
```

The first command lists the versions you uploaded, newest first. Pick an ID such as `327de512-dd37`, and switch to it with the second command.

After you go back, the next `sdb deploy` publishes the data as it is at that time. Stop scheduled deploys until the data is fixed.

| Command | What it does |
|---|---|
| `sdb deploy` | Builds, uploads, checks, and switches |
| `sdb versions upload` | Does the same, but does not switch |
| `sdb versions deploy <id>` | Switches to an uploaded version |
| `sdb versions list` | Lists the versions |
| `sdb versions compare <id> [<id>]` | Compares the search results of the version in use with another version, or of two versions. Needs [`check.compare`](check.md#compare-with-the-version-in-use) |
| `sdb versions prune --keep <n>` | Deletes old versions |

- If the upload fails halfway, run the same command again. It sends only the remaining files.
- If another deploy switched versions during your build, SDB stops without switching.
- With `check.compare`, SDB stops without switching when the results differ too much from the published data. See [Compare with the version in use](check.md#compare-with-the-version-in-use).

### Delete old versions

`sdb deploy` does not delete old versions. After a deploy, run `sdb versions prune --keep 3` to keep the three newest versions and the version in use, and delete the others.

- Keep at least two. An app keeps reading the version that was in use when it created its client. If you delete those files, searches in running apps fail.
- "Newest" is by upload time. If you went back to an earlier version, or uploaded several times without switching, check with `sdb versions list` that the version you used until now will stay.
- Do not run it at the same time as `sdb deploy` or the other `sdb versions` commands.
- If it stops halfway, run it again to delete the rest.
- When a file in `current/` is damaged, it deletes nothing, because it cannot tell which version is in use. Apps cannot open the index either. Run `sdb deploy` or `sdb versions deploy <id>` to repair it.

## When you change searches or columns

When only the data changed, run `sdb deploy`, and the published app reads the new data. When you changed the searches or the column types, you also need to deploy the app.

| What you changed | What to do |
|---|---|
| Only data | `sdb deploy` |
| Search settings or column types | `sdb build`, `sdb deploy`, then deploy the app |

Until you deploy the app, the published app keeps reading the previous index, so its searches keep working.

SDB does this by giving a number to each combination of search settings and column types. An app reads only an index with its own number. The number is the last four characters of a version ID. `sdb build` writes it in `sdb.generated.ts`, and `sdb deploy` stops before the upload when the number is different.

- An update of SDB can also change the number. SDB then tells you that the app needs a deploy.
- After the number changes, `sdb deploy` no longer updates the data that apps with the previous number read. Deploy the app soon.
- `sdb versions prune --keep 3` keeps three versions for each number.
