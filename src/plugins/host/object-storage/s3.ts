import type { HostPlugin } from "../../../core/host.js";
import { objectStorage } from "./plugin.js";
import { fromEnvironment, openBucket } from "./storage.js";

/** Files are uploaded with one request each, from memory. */
export const uploadLimit = 1024 ** 3;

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
  storage: () =>
    openBucket(
      { endpoint, region, bucket, prefix },
      fromEnvironment("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"),
    ),
});
