import type { HostPlugin } from "../../../core/host.js";

/** Cloudflare R2. Each build gets its own directory, and current.json selects one. */
export const r2 = ({ latencyMs = null }: { latencyMs?: number | null } = {}) =>
  ({
    delivery: "versioned",
    maxFiles: null,
    maxFile: 5 * 1024 ** 4 - 5 * 1024 ** 3,
    range: true,
    latencyMs,
  }) as const satisfies HostPlugin;
