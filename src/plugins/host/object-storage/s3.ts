import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";
import type { HostPlugin, Storage } from "../../../core/host.js";
import { objectStorage } from "./plugin.js";
import { matchEtag, openStorage, secret, uploadLimit, type Service } from "./storage.js";

/** The list of the S3 API, version 2. */
export const listV2: Service["list"] = {
  query: { "list-type": "2" },
  entry: "Contents",
  key: "Key",
  size: "Size",
  next: "NextContinuationToken",
  after: "continuation-token",
};

/** Opens a bucket through the S3 API. The names are those of the environment variables. */
export function openBucket(
  { endpoint, region, bucket, prefix }: { endpoint: string; region: string; bucket: string; prefix?: string },
  id: string,
  key: string,
  session?: string,
): Storage {
  if (!/^[\w.-]+$/.test(bucket)) throw Error("Invalid bucket " + JSON.stringify(bucket));
  const client = new AwsClient({
    accessKeyId: secret(id),
    secretAccessKey: secret(key),
    ...(session && process.env[session] && { sessionToken: secret(session) }),
    service: "s3",
    region,
    retries: 0,
  });
  const root = `${endpoint.replace(/\/$/, "")}/${bucket}`;
  return openStorage({
    bucket: "bucket " + bucket,
    endpoint,
    prefix,
    url: (path, query) => (query ? `${root}?${query}` : `${root}/${path}`),
    send: (url, init) => client.fetch(url, init),
    upload: (data) => ({ "X-Amz-Content-Sha256": createHash("sha256").update(data).digest("hex") }),
    condition: matchEtag,
    // A response that R2 compressed has a weak ETag, which never matches in If-Match.
    etag: (headers) => headers.get("etag")?.replace(/^W\//, "") ?? null,
    list: listV2,
    missing: "NoSuchBucket",
  });
}

/**
 * Amazon S3, or a service with the same API at another endpoint. sdb deploy reads
 * AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, and AWS_SESSION_TOKEN when there is one.
 */
export const s3 = ({
  bucket,
  region,
  endpoint = `https://s3.${region}.amazonaws.com`,
  prefix,
  latencyMs,
}: {
  bucket: string;
  region: string;
  endpoint?: string;
  /** Directory inside the bucket, such as "items/". */
  prefix?: string;
  latencyMs?: number | null;
}): HostPlugin => ({
  ...objectStorage({ latencyMs }),
  maxFile: uploadLimit,
  storage: () => {
    // It accepts S3 requests, but ignores the conditions that keep deploys apart.
    if (new URL(endpoint).hostname.endsWith("storage.googleapis.com"))
      throw Error("Use gcs() from static-db-builder/host/gcs for Google Cloud Storage");
    return openBucket(
      { endpoint, region, bucket, prefix },
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_SESSION_TOKEN",
    );
  },
});
