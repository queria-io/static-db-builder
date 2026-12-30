// node benchmarks/partitioning/summary.mjs <reports of experiment.mjs...>
// Prints the tables of DECISION.md and applies the thresholds of PLAN.md.
import { readFile } from "node:fs/promises";

const reports = await Promise.all(process.argv.slice(2).map(async (path) => JSON.parse(await readFile(path))));
const mixes = ["typing", "lookup"];
const ratio = (value) => value.toFixed(2);
const row = (cells) => console.log("| " + cells.join(" | ") + " |");
const table = (head, rows) => {
  row(head);
  row(head.map((_, i) => (i ? "---:" : "---")));
  rows.forEach(row);
  console.log();
};
const compare = (a, b) => ({
  bytes: a.bytes[0.25] / b.bytes[0.25],
  full: a.bytes.full / b.bytes.full,
  p95: Object.keys(a.first).map((network) => a.first[network].p95 / b.first[network].p95),
});

for (const { name, rules, library, header, row: rowBytes, auto, rows, terms, postings, kinds, ...rest } of reports) {
  console.log(`### ${name}\n\n${rows} rows, ${terms} terms, ${postings} postings, H = ${header}, r = ${rowBytes}, auto = ${auto}, sha256 ${rest.sha256}\n`);
  console.log(JSON.stringify(kinds) + "\n");
  for (const mix of mixes)
    table([mix, "Files", "First page", "q = 0.25", "q = 0.75", "Full", "Requests, first", "Rounds, first", "Requests, full", "p50 / p95 ms, first", "p95 ms, full", "Largest round, KB"],
      Object.entries(rules).map(([rule, { files, feasible, mixes }]) => {
        const at = mixes[mix].all, base = rules.auto.mixes[mix].all;
        return [rule, files + (feasible ? "" : " (over)"), ...[0, 0.25, 0.75, "full"].map((q) => ratio(at.bytes[q] / base.bytes[q])),
          at.requests.first, at.rounds.first, at.requests.full, `${Math.round(at.first.mobile.p50)} / ${Math.round(at.first.mobile.p95)}`,
          Math.round(at.full.mobile.p95), Math.round(at.largestRound / 1024)];
      }));
  table(["Real index", "Files", "Index MB", "Manifest B", "Build s", "Peak MB"], Object.entries(library).map(([setting, l]) =>
    [setting, l.files, (l.indexBytes / 1e6).toFixed(1), l.manifestBytes, (l.buildMs / 1000).toFixed(1), l.peakMB]));
  table(["Model against client", "First bytes", "Full bytes", "Largest error of a query", "Different request counts"],
    Object.entries(rules).flatMap(([rule, { mixes }]) => Object.entries(mixes).filter(([, m]) => m.error)
      .map(([mix, { error }]) => [`${rule}, ${mix}`, error.first.total, error.full.total, Math.max(error.first.max, error.full.max), error.requests])));
}

const checks = reports.flatMap(({ name, rules }) => mixes.map((mix) => {
  const { auto, "auto growing": candidate } = rules;
  const [a, b] = [candidate.mixes[mix], auto.mixes[mix]];
  const all = compare(a.all, b.all);
  const filtered = a.filtered && compare(a.filtered, b.filtered);
  const fixed = Object.entries(rules).filter(([rule, { feasible }]) => rule.startsWith("fixed") && feasible)
    .map(([rule, { mixes }]) => [rule, mixes[mix].all.bytes[0.25]]).reduce((x, y) => (y[1] < x[1] ? y : x));
  return {
    set: `${name}, ${mix}`, modelError: b.error?.first.total ?? NaN, bytes: all.bytes, full: all.full, p95: Math.max(...all.p95),
    files: candidate.files / auto.files, filtered: filtered?.bytes, largest: a.all.largestRound / b.all.largestRound,
    largestBytes: a.all.largestRound, autoToBest: b.all.bytes[0.25] / fixed[1], best: fixed[0],
    learned: ["per token", "variable"].map((rule) => rules[rule].mixes[mix].all.bytes[0.25] / a.all.bytes[0.25]),
  };
}));
table(["auto growing / auto", "Bytes, q = 0.25", "Full bytes", "p95 first page, worst network", "Files", "Filtered bytes", "Largest round", "auto / best fixed", "per token, variable / auto growing", "Model error"],
  checks.map((c) => [c.set, ratio(c.bytes), ratio(c.full), ratio(c.p95), ratio(c.files), c.filtered ? ratio(c.filtered) : "", ratio(c.largest),
    `${ratio(c.autoToBest)} (${c.best})`, c.learned.map(ratio).join(", "), c.modelError]));

const saves = reports.filter(({ name }) => checks.filter((c) => c.set.startsWith(name)).every((c) => c.full <= 0.95)).length;
const failed = checks.flatMap((c) => [
  [c.bytes <= 1.02, "bytes"], [c.full <= 1, "full bytes"], [c.p95 <= 1.05, "p95"], [c.files <= 1, "files"],
  [!(c.filtered > 1.05), "filtered"], [c.largest <= 1.25 || c.largestBytes < 1e6, "largest round"], [Math.abs(c.modelError) <= 0.03, "model"],
].filter(([ok]) => !ok).map(([, what]) => `${c.set}: ${what}`));
console.log("Sets that save 5% of full bytes:", saves);
console.log("Failed:", failed.join("; ") || "none");
console.log("Change to auto growing:", !failed.length && saves >= 2);
console.log("auto within 1.10 of the best fixed size:", checks.every((c) => c.autoToBest <= 1.1));
console.log("Sets where learned rules save 5% on lookup:", checks.filter((c) => c.set.endsWith("lookup") && Math.min(...c.learned) <= 0.95).length);
