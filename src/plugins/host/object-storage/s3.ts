import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { AwsClient } from "aws4fetch";
import type { HostPlugin, Storage } from "../../../core/host.js";
import { issue, issued, renewed } from "./credentials.js";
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

type Keys = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };

/** Opens a bucket through the S3 API. */
export function openBucket(
  { endpoint, region, bucket, prefix }: { endpoint: string; region: string; bucket: string; prefix?: string },
  keys: () => Promise<Keys>,
  use?: "deploy" | "search",
): Storage {
  if (!/^[\w.-]+$/.test(bucket)) throw Error("Invalid bucket " + JSON.stringify(bucket));
  const root = `${endpoint.replace(/\/$/, "")}/${bucket}`;
  return openStorage({
    bucket: "bucket " + bucket,
    endpoint,
    prefix,
    url: (path, query) => (query ? `${root}?${query}` : `${root}/${path}`),
    authorize: async () => {
      const client = new AwsClient({ ...(await keys()), service: "s3", region, retries: 0 });
      return (url, init) => client.fetch(url, init);
    },
    upload: (data) => ({ "X-Amz-Content-Sha256": createHash("sha256").update(data).digest("hex") }),
    condition: matchEtag,
    // A response that R2 compressed has a weak ETag, which never matches in If-Match.
    etag: (headers) => headers.get("etag")?.replace(/^W\//, "") ?? null,
    list: listV2,
    missing: "NoSuchBucket",
  }, use);
}

/** The keys in the environment, or those that Amazon ECS and EKS issue to a container. */
function awsKeys(): () => Promise<Keys> {
  const { env } = process;
  const url = env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI
    ? "http://169.254.170.2" + env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI
    : env.AWS_CONTAINER_CREDENTIALS_FULL_URI;
  if (!env.AWS_ACCESS_KEY_ID && url) {
    const name = "the container credentials of AWS";
    return renewed(async () => {
      const file = env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE;
      const authorization = file
        ? (await readFile(file, "utf8")).trim()
        : env.AWS_CONTAINER_AUTHORIZATION_TOKEN;
      const found = await issue(name, url, authorization ? { Authorization: authorization } : {});
      const expires = Date.parse(String(found.Expiration));
      const text = (key: string) => issued(name, found[key], expires).value;
      return {
        value: {
          accessKeyId: text("AccessKeyId"),
          secretAccessKey: text("SecretAccessKey"),
          sessionToken: text("Token"),
        },
        expires,
      };
    });
  }
  const keys = {
    accessKeyId: secret("AWS_ACCESS_KEY_ID"),
    secretAccessKey: secret("AWS_SECRET_ACCESS_KEY"),
    ...(env.AWS_SESSION_TOKEN && { sessionToken: secret("AWS_SESSION_TOKEN") }),
  };
  return async () => keys;
}

/**
 * Amazon S3, or a service with the same API at another endpoint. Uses AWS_ACCESS_KEY_ID and
 * AWS_SECRET_ACCESS_KEY, and AWS_SESSION_TOKEN when there is one. AWS Lambda sets them for the role
 * of the function. Without them, uses the role of the container in Amazon ECS and EKS.
 */
export const s3 = ({
  bucket,
  region,
  endpoint = `https://s3.${region}.amazonaws.com`,
  prefix,
}: {
  bucket: string;
  region: string;
  endpoint?: string;
  /** Directory inside the bucket, such as "items/". */
  prefix?: string;
}): HostPlugin => ({
  ...objectStorage(),
  maxFile: uploadLimit,
  storage: (use) => {
    // It accepts S3 requests, but ignores the conditions that keep deploys apart.
    if (new URL(endpoint).hostname.endsWith("storage.googleapis.com"))
      throw Error("Use gcs() from static-db-builder/host/gcs for Google Cloud Storage");
    return openBucket({ endpoint, region, bucket, prefix }, awsKeys(), use);
  },
});
