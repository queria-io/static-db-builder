import type { HostPlugin } from "../../../core/host.js";

/** Static assets of Cloudflare Workers. The files are deployed together with the app. */
export const workersAssets = ({ latencyMs = null }: { latencyMs?: number | null } = {}) =>
  ({
    delivery: "bundled",
    maxFiles: 100_000,
    reserveFiles: 5_000,
    maxFile: 25 * 1024 ** 2,
    range: false,
    latencyMs,
  }) as const satisfies HostPlugin;
