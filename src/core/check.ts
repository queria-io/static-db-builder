import { setImmediate } from "node:timers";

import type { Read, RangeRead } from "./read.js";
type Load = <V>(path: string, stage: number) => Promise<V[]>;

// For checks only. All external I/O must go through read, and run must await everything it starts.
export async function waves<T>(
  run: (
    read: Read,
    uncached: Read,
    fetchAsset: <V>(task: () => Promise<V>) => Promise<V>,
  ) => Promise<T>,
  load: Load,
  range?: RangeRead,
  trace?: number[],
) {
  const kept = new Map<string, Promise<unknown[]>>();
  let stages = 0;
  let reads = 0;
  // Wait for every result of a stage, then release them in request order.
  const pending: ((stage: number) => Promise<() => void>)[] = [];
  async function flush() {
    const stage = ++stages;
    trace?.push(pending.length);
    const release = await Promise.all(pending.splice(0).map((start) => start(stage)));
    for (const finish of release) finish();
  }
  function enqueue<V>(task: (stage: number) => Promise<V>) {
    reads++;
    return new Promise<V>((resolve, reject) => {
      if (!pending.length) setImmediate(flush);
      pending.push(async (stage) => {
        try {
          const value = await task(stage);
          return () => resolve(value);
        } catch (e) {
          return () => reject(e);
        }
      });
    });
  }
  function reader(cache: boolean): Read {
    const read: Read = <V>(path: string) => {
      if (cache && kept.has(path)) return kept.get(path) as Promise<V[]>;
      const result = enqueue((stage) => load<V>(path, stage));
      if (cache) kept.set(path, result);
      return result;
    };
    if (!cache) read.uncached = true;
    if (range) read.range = (path, start, length) => enqueue(() => range(path, start, length));
    return read;
  }
  const answer = await run(reader(true), reader(false), enqueue);
  return { answer, stages, reads };
}

export type Sample = {
  answer: string;
  stages: number;
  reads: number;
  bytes: number;
  weight?: number;
  byStage?: readonly number[];
};

function validate(base: readonly Sample[], trial: readonly Sample[]) {
  if (!base.length || base.length !== trial.length) throw Error("missing answers");
  for (const [i, b] of base.entries()) {
    const c = trial[i];
    if (!b.answer || c.answer !== b.answer) throw Error("answer " + i);
    const weight = b.weight ?? 1;
    if (!(weight > 0 && Number.isFinite(weight)) || (c.weight ?? weight) !== weight)
      throw Error("weight " + i);
    for (const r of [b, c]) {
      for (const key of ["stages", "reads", "bytes"] as const)
        if (!Number.isSafeInteger(r[key]) || r[key] < 0) throw Error(key + " " + i);
    }
  }
}

// Each replayed query counts once. The per-key byte cap is checked at build time.
export function checkExact(base: readonly Sample[], trial: readonly Sample[]) {
  validate(base, trial);
  checkDistribution(base, trial, ["bytes", "reads", "stages"]);
}
function checkDistribution(
  base: readonly Sample[],
  trial: readonly Sample[],
  keys: ("bytes" | "reads" | "stages")[],
) {
  const rank = Math.ceil(0.95 * base.length) - 1;
  for (const key of keys) {
    const total = (rows: readonly Sample[]) => rows.reduce((n, r) => n + BigInt(r[key]), 0n);
    const p95 = (rows: readonly Sample[]) => rows.map((r) => r[key]).sort((a, b) => a - b)[rank];
    if (total(trial) > total(base)) throw Error(key + " total");
    if (p95(trial) > p95(base)) throw Error(key + " p95");
  }
}

export function check(base: readonly Sample[], trial: readonly Sample[], growth = 0.05) {
  if (!Number.isFinite(growth) || growth < 0) throw Error("invalid growth");
  validate(base, trial);
  for (const [i, b] of base.entries()) {
    if (trial[i].stages > b.stages) throw Error("stages " + i);
  }
  for (const key of ["reads", "bytes"] as const) {
    const total = (rows: readonly Sample[]) =>
      rows.reduce((sum, r, i) => sum + r[key] * (base[i].weight ?? 1), 0);
    const limit = total(base) * (1 + growth);
    if (!Number.isFinite(limit) || total(trial) > limit) throw Error(key + " budget");
  }
}

// Run the aggregate check and repeat it for individual sentinel queries.
// An increased request count can otherwise be hidden by the traffic mix.
export function checkReads(
  base: Sample[],
  trial: Sample[],
  sentinels: number[] = [],
  growth = 0.05,
) {
  check(base, trial, growth);
  for (const i of sentinels) {
    if (!Number.isSafeInteger(i) || i < 0 || i >= base.length) throw Error("unknown sentinel");
    try {
      check([base[i]], [trial[i]], growth);
    } catch (e) {
      throw Error("sentinel " + i + ": " + String(e));
    }
  }
  // Even low-frequency queries outside the selected sentinels must not fan out silently.
  for (const [i, before] of base.entries()) {
    if (trial[i].reads > 2 * before.reads) throw Error("reads spike " + i);
  }
}

// Only prefix layouts may trade extra parallel reads for a strict byte saving.
// Require measured fan-out, not just equal total depth or aggregate savings.
export function checkPrefix(base: readonly Sample[], trial: readonly Sample[]) {
  validate(base, trial);
  for (const [i, after] of trial.entries()) {
    const before = base[i];
    if (after.stages > before.stages) throw Error("stages " + i);
    if (after.reads <= before.reads) continue;
    if (after.bytes >= before.bytes) throw Error("reads without byte saving " + i);
    for (const sample of [before, after]) {
      const widths = sample.byStage;
      if (
        !widths ||
        widths.length !== sample.stages ||
        widths.some((n) => !Number.isSafeInteger(n) || n < 1) ||
        widths.reduce((a, b) => a + b, 0) !== sample.reads
      )
        throw Error("missing stage evidence " + i);
    }
    const extra = after.byStage!.reduce(
      (sum, n, j) => sum + Math.max(0, n - before.byStage![j]),
      0,
    );
    if (extra < after.reads - before.reads) throw Error("reads not parallel " + i);
  }
  checkDistribution(base, trial, ["bytes", "stages"]);
}
