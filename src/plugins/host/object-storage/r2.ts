import { checkSettings } from "../../../core/settings.js";
import type { HostPlugin } from "../../../core/host.js";
import { objectStorage } from "./plugin.js";
import { openBucket } from "./s3.js";
import { secret, uploadLimit } from "./storage.js";

/** Cloudflare R2. Uses R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. */
export const r2 = (options: {
  accountId: string;
  bucket: string;
  /** For a bucket created in a jurisdiction. */
  jurisdiction?: "eu" | "fedramp";
  /** Directory inside the bucket, such as "items/". */
  prefix?: string;
}): HostPlugin => {
  checkSettings("r2()", options, ["accountId", "bucket", "jurisdiction", "prefix"]);
  const { accountId, bucket, jurisdiction, prefix } = options;
  return {
    ...objectStorage(),
    maxFile: uploadLimit,
    storage: (use) => {
      if (!/^[0-9a-f]{32}$/.test(accountId))
        throw Error("Set accountId of r2() to the 32 characters shown in the Cloudflare dashboard");
      const place = jurisdiction ? accountId + "." + jurisdiction : accountId;
      const keys = {
        accessKeyId: secret("R2_ACCESS_KEY_ID"),
        secretAccessKey: secret("R2_SECRET_ACCESS_KEY"),
      };
      return openBucket(
        { endpoint: `https://${place}.r2.cloudflarestorage.com`, region: "auto", bucket, prefix },
        async () => keys,
        use,
      );
    },
  };
};
