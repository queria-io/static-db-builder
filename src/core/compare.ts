// Compares the searches of two versions. The data may differ, so answers may change.
import {
  readInputs,
  replay,
  verifyEngines,
  type CheckTarget,
  type Replayed,
  type SearchCheck,
  type Side,
} from "./queries.js";

type Totals = { reads: number; bytes: number; trips: number };
export type Comparison = {
  queries: number;
  /** Queries with another answer. An error counts as an answer. */
  changed: { query: string; before: string; after: string }[];
  /** Totals of the queries that both versions answered. */
  before: Totals;
  after: Totals;
  /** Why sdb deploy does not switch. Empty when nothing is over a limit. */
  problems: string[];
};

const count = (n: number, one: string, many = one + "s") =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const percent = (ratio: number) => `${Number((ratio * 100).toFixed(2))}%`;

function totals(samples: readonly Replayed[]): Totals {
  const sum = (key: "reads" | "bytes" | "stages") => samples.reduce((n, s) => n + s[key], 0);
  return { reads: sum("reads"), bytes: sum("bytes"), trips: sum("stages") };
}

/**
 * Runs check.compare.inputs on both versions. They must have the same contract, because one set of
 * declarations reads both.
 */
export async function compareSearch<Q>(
  check: SearchCheck<Q>,
  from: Side,
  to: Side,
  config: CheckTarget,
): Promise<Comparison> {
  const { maxGrowth = 0.05, maxChanged } = check;
  for (const { manifest } of [from, to]) verifyEngines(manifest, to.manifest, config);
  const { lines } = await readInputs(check);
  const old = await replay(check, lines, from, config, { keep: true });
  const now = await replay(check, lines, to, config, { keep: true });
  const shown = ({ text, error }: Replayed) => (error === undefined ? text! : "Error: " + error);
  const changed = [];
  const answered: [Replayed, Replayed][] = [];
  let failed = 0;
  let slower = 0;
  for (const [i, query] of lines.entries()) {
    const [a, b] = [old[i], now[i]];
    const same = shown(a) === shown(b);
    if (!same) changed.push({ query, before: shown(a), after: shown(b) });
    if (b.error !== undefined) failed++;
    if (a.error !== undefined || b.error !== undefined) continue;
    answered.push([a, b]);
    // A longer answer can need more round trips. The same answer should not.
    if (same && b.stages > a.stages) slower++;
  }
  const before = totals(answered.map(([a]) => a));
  const after = totals(answered.map(([, b]) => b));
  const problems = [];
  if (failed) problems.push(`${count(failed, "query", "queries")} failed`);
  const share = changed.length / lines.length;
  if (changed.length && from.manifest.sourceVersion === to.manifest.sourceVersion)
    problems.push(`${count(changed.length, "answer")} changed, but the source data did not`);
  else if (maxChanged !== undefined && share > maxChanged)
    problems.push(
      `${percent(share)} of the answers changed. check.compare.maxChanged allows ${percent(maxChanged)}`,
    );
  for (const key of ["reads", "bytes"] as const)
    if (after[key] > before[key] * (1 + maxGrowth))
      problems.push(
        `${key} grew from ${before[key]} to ${after[key]}. check.compare.maxGrowth allows ${percent(maxGrowth)}`,
      );
  if (slower)
    problems.push(
      `${count(slower, "query", "queries")} with the same answer needed more round trips`,
    );
  return { queries: lines.length, changed, before, after, problems };
}

export function printed(
  { queries, changed, before, after }: Comparison,
  title: string,
  answers = false,
) {
  const row = (name: string, a: number, b: number) =>
    `  ${name.padEnd(12)}${a.toLocaleString("en-US")} -> ${b.toLocaleString("en-US")}`;
  return [
    `${title}, ${count(queries, "query", "queries")}`,
    `  ${"answers".padEnd(12)}${changed.length.toLocaleString("en-US")} changed`,
    row("reads", before.reads, after.reads),
    row("bytes", before.bytes, after.bytes),
    row("round trips", before.trips, after.trips),
    ...(answers
      ? changed.flatMap(({ query, before, after }) => {
          const [a, b] = around(before, after);
          return ["", query, "  before  " + a, "  after   " + b];
        })
      : []),
  ].join("\n");
}

/** The part of two long answers where they first differ. */
function around(a: string, b: string, length = 300) {
  let first = 0;
  while (first < a.length && a[first] === b[first]) first++;
  const start = Math.max(a.length, b.length) > length ? Math.max(0, first - 60) : 0;
  return [a, b].map(
    (text) =>
      (start ? "…" : "") +
      text.slice(start, start + length) +
      (text.length > start + length ? "…" : ""),
  );
}
