import type { HostPlugin } from "../../../core/host.js";
import { objectStorage } from "./plugin.js";
import { uploadLimit } from "./s3.js";
import { fromEnvironment, openBucket } from "./storage.js";

/** Cloudflare R2. sdb deploy reads R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. */
export const r2 = ({
  accountId,
  bucket,
  jurisdiction,
  prefix,
  latencyMs,
}: {
  accountId: string;
  bucket: string;
  /** For a bucket created in a jurisdiction. */
  jurisdiction?: "eu" | "fedramp";
  /** Directory inside the bucket, such as "items/". */
  prefix?: string;
  latencyMs?: number | null;
}): HostPlugin => ({
  ...objectStorage({ latencyMs }),
  maxFile: uploadLimit,
  storage: () => {
    if (!/^[0-9a-f]{32}$/.test(accountId))
      throw Error("Set accountId of r2() to the 32 characters shown in the Cloudflare dashboard");
    const place = jurisdiction ? accountId + "." + jurisdiction : accountId;
    return openBucket(
      { endpoint: `https://${place}.r2.cloudflarestorage.com`, region: "auto", bucket, prefix },
      fromEnvironment("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"),
    );
  },
});
