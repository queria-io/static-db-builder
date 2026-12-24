import { createHash } from "node:crypto";
import type { HostPlugin } from "../../../core/host.js";
import { objectStorage } from "./plugin.js";
import { listV2 } from "./s3.js";
import { openStorage, secret, uploadLimit } from "./storage.js";

/** Google Cloud Storage. sdb deploy reads GOOGLE_OAUTH_ACCESS_TOKEN. */
export const gcs = ({
  bucket,
  prefix,
  endpoint = "https://storage.googleapis.com",
  latencyMs,
}: {
  bucket: string;
  /** Directory inside the bucket, such as "items/". */
  prefix?: string;
  endpoint?: string;
  latencyMs?: number | null;
}): HostPlugin => ({
  ...objectStorage({ latencyMs }),
  maxFile: uploadLimit,
  storage: () => {
    if (!/^[\w.-]+$/.test(bucket)) throw Error("Invalid bucket " + JSON.stringify(bucket));
    const authorization = "Bearer " + secret("GOOGLE_OAUTH_ACCESS_TOKEN");
    const root = `${endpoint.replace(/\/$/, "")}/${bucket}`;
    // The XML API is close to S3, but conditions on uploads use the generation of the object.
    return openStorage({
      bucket: "bucket " + bucket,
      endpoint,
      prefix,
      url: (path, query) => (query ? `${root}?${query}` : `${root}/${path}`),
      send: (url, init) =>
        fetch(url, { ...init, headers: { ...init.headers, Authorization: authorization } }),
      upload: (data) => ({ "Content-MD5": createHash("md5").update(data).digest("base64") }),
      condition: (expected) => ({ "x-goog-if-generation-match": expected ?? "0" }),
      etag: (headers) => headers.get("x-goog-generation"),
      list: listV2,
      missing: "NoSuchBucket",
    });
  },
});
