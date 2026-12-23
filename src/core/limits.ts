import { targetPlugin, type Target } from "./target.js";

export const defaultReadBytes = 64 * 1024;
const unlimited = Number.MAX_SAFE_INTEGER;
function cap(value: number | undefined, ceiling: number) {
  if (value === undefined) return ceiling;
  if (!Number.isSafeInteger(value) || value < 1) throw Error("invalid target limit");
  return Math.min(ceiling, value);
}
export function limitsOf(target: Target) {
  const plugin = targetPlugin(target.host);
  return {
    range: plugin.range,
    latencyMs: plugin.latencyMs,
    maxFiles: cap(
      target.limits?.maxFiles,
      (plugin.maxFiles ?? unlimited) - (plugin.reserveFiles ?? 0),
    ),
    maxFile: cap(target.limits?.maxFile, plugin.maxFile),
    maxReadBytes: cap(target.limits?.maxReadBytes ?? defaultReadBytes, unlimited),
  };
}
