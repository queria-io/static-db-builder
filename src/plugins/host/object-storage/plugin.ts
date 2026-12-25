import type { HostPlugin } from "../../../core/host.js";

/**
 * Object storage such as Cloudflare R2, Amazon S3 and Google Cloud Storage. Each build gets its own
 * directory, and current.json selects one. maxFile is the lowest limit of the three.
 */
export const objectStorage = () =>
  ({
    delivery: "versioned",
    maxFiles: null,
    maxFile: 5 * 1024 ** 4 - 5 * 1024 ** 3,
    range: true,
  }) as const satisfies HostPlugin;
