import { checkSettings } from "../../../core/settings.js";
import type { HostPlugin } from "../../../core/host.js";

/**
 * Static assets of Cloudflare Workers. The files are deployed together with the app. directory is
 * the folder of the index, by default ./public/sdb.
 */
export const workersAssets = (options: { directory?: string } = {}) => {
  checkSettings("workersAssets()", options, ["directory"]);
  const { directory } = options;
  return {
    delivery: "bundled",
    ...(directory !== undefined && { directory }),
    maxFiles: 100_000,
    reserveFiles: 5_000,
    maxFile: 25 * 1024 ** 2,
    range: false,
  } as const satisfies HostPlugin;
};
