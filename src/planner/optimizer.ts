import { targetPlugin, type Target } from "../target.js";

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

// Reserve headroom for skew, Parquet metadata and per-file dictionaries.
// The estimate alone never certifies compliance with the read limit.
export function lookupPlan(
  bytes: number,
  slots: number,
  maxFile: number,
  maxReadBytes = defaultReadBytes,
  range = true,
) {
  if (
    ![bytes, slots, maxFile, maxReadBytes].every(Number.isSafeInteger) ||
    bytes < 0 ||
    slots < 1 ||
    maxFile < 1 ||
    maxReadBytes < 1
  )
    throw Error("invalid byte estimate or no partition budget");
  const target = Math.max(1, Math.floor(Math.min(maxReadBytes / 4, maxFile / 2)));
  const wanted = 2 ** Math.ceil(Math.log2(Math.max(1, bytes / target)));
  if (wanted <= slots) return { buckets: wanted, partial: false };
  if (!range) return { buckets: 2 ** Math.floor(Math.log2(slots)), partial: false };
  // Pack groups into larger objects. Using every slot could leave only
  // one row group in each object while duplicating thousands of footers.
  const packing = Math.min(1024 ** 2, Math.max(1, Math.floor(maxFile / 2)));
  const buckets = Math.min(slots, 2 ** Math.ceil(Math.log2(Math.max(1, bytes / packing))));
  return { buckets, partial: true };
}

// A batch may touch several dictionary shards. Share the target between them.
// Keep a whole-file reader for batches: disjoint ranges cost extra requests.
export function batchPlan(
  bytes: number,
  slots: number,
  limits: ReturnType<typeof limitsOf>,
  batchSize: number,
) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw Error("invalid batch size");
  // Reserve half a batch for skew. For a single large list keep more room for collisions.
  const budget = Math.max(
    1,
    Math.floor(limits.maxReadBytes * (batchSize === 1 ? 0.5 : 2 / batchSize)),
  );
  const plan = lookupPlan(bytes, slots, limits.maxFile, budget);
  return {
    buckets: plan.partial ? 2 ** Math.floor(Math.log2(slots)) : plan.buckets,
    partial: false,
  };
}

// A filtered table shares one bucket count across its groups. The read target
// applies to the mean list, the hard file ceiling also to the largest list.
// The writer still checks actual file sizes after hashing.
export function filterPlan(
  stats: { bytes: number; largest: number; values: number; groups: number; nullGroups: number },
  slots: number,
  limits: ReturnType<typeof limitsOf>,
) {
  const { bytes, largest, values, groups, nullGroups } = stats;
  const mean = Math.ceil(bytes / Math.max(1, groups));
  const byRead = lookupPlan(mean, unlimited, limits.maxFile, limits.maxReadBytes).buckets;
  const byFile = lookupPlan(largest, unlimited, limits.maxFile, unlimited).buckets;
  const floorPower = (n: number) => 2 ** Math.floor(Math.log2(Math.max(1, n)));
  const requested = Math.min(Math.max(byRead, byFile), floorPower(values));
  // Only groups containing NULL create the separate missing-value file.
  const available = groups ? Math.floor((slots - nullGroups) / groups) : 1;
  return { requested, buckets: Math.min(requested, floorPower(available)) };
}
