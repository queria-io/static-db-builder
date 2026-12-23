import { checkHost, type Destination } from "./host.js";

export const defaultReadBytes = 64 * 1024;
const unlimited = Number.MAX_SAFE_INTEGER;
function cap(value: number | undefined, ceiling: number) {
  if (value === undefined) return ceiling;
  if (!Number.isSafeInteger(value) || value < 1) throw Error("invalid limit");
  return Math.min(ceiling, value);
}
export function limitsOf(destination: Destination) {
  const plugin = checkHost(destination.host);
  return {
    range: plugin.range,
    latencyMs: plugin.latencyMs,
    maxFiles: cap(
      destination.limits?.maxFiles,
      (plugin.maxFiles ?? unlimited) - (plugin.reserveFiles ?? 0),
    ),
    maxFile: cap(destination.limits?.maxFile, plugin.maxFile),
    maxReadBytes: cap(destination.limits?.maxReadBytes ?? defaultReadBytes, unlimited),
  };
}
