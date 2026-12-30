// node benchmarks/partitioning/sizes-summary.mjs <report>... prints the tables of SIZING.md
import { readFile } from "node:fs/promises";

const reports = await Promise.all(process.argv.slice(2).map(async (path) => JSON.parse(await readFile(path))));
const mixes = ["typing", "lookup"];
const fixed = (value) => value.toFixed(2);
const pair = (read) => mixes.map(read).join(" / ");
const print = (head, rows) => console.log(["", ...[head, head.map((_, i) => (i ? "---:" : "---")), ...rows]
  .map((cells) => "| " + cells.join(" | ") + " |")].join("\n"));

for (const setting of ["excess 1", "excess 2"]) {
  console.log("\n" + setting + " / auto, typing / lookup");
  print(["Set", "First page", "All pages", "Requests", "p50, mobile", "p95, worst network", "Files", "Index bytes",
    "Queries over 10% worse", "Worst query"], reports.map(({ name, settings }) => {
    const [a, b] = [settings[setting], settings.auto];
    const ratio = (read) => pair((mix) => fixed(read(a.mixes[mix]) / read(b.mixes[mix])));
    return [name, ratio((m) => m.bytes.first), ratio((m) => m.bytes.full), ratio((m) => m.requests),
      ratio((m) => m.latency.mobile.p50),
      pair((mix) => fixed(Math.max(...Object.keys(a.mixes[mix].latency)
        .map((net) => a.mixes[mix].latency[net].p95 / b.mixes[mix].latency[net].p95)))),
      `${b.files} → ${a.files}`, fixed(a.indexBytes / b.indexBytes),
      pair((mix) => (a.mixes[mix].perQuery.over10 / 3).toFixed(1) + "%"),
      pair((mix) => fixed(a.mixes[mix].perQuery.max))];
  }));
}
console.log("\nBytes of a first page on average, auto → excess 1");
print(["Set", "Mix", "Manifest", "Dictionary", "Filters", "Postings"], reports.flatMap(({ name, settings }) =>
  mixes.map((mix) => [name, mix, ...["manifest", "dictionary", "filters", "postings"].map((part) =>
    ["auto", "excess 1"].map((s) => Math.round(settings[s].mixes[mix].parts[part] / 300)).join(" → "))])));
