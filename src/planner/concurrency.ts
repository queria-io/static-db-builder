/**
 * One unresolved query can already fan out to every chosen term and filter value,
 * alongside the caller's context lookup. Compressed file sizes don't bound the
 * decoded rows held until resolution. Avoid overlapping those sets by default.
 * This affects only fallback queries within one batch, never dictionary prefetch.
 */
export function planFallbackConcurrency(override = 1) {
  if (!Number.isSafeInteger(override) || override < 1) throw Error("invalid search concurrency");
  return (pending: number) => Math.min(pending, override);
}
