// node benchmarks/partitioning/trips-summary.mjs <report>... prints Markdown tables, relative to "auto".
import { readFile } from "node:fs/promises";

const reports = await Promise.all(process.argv.slice(2).map(async (path) => JSON.parse(await readFile(path))));
const pair = (read) => ["typing", "lookup"].map((mix) => read(mix)).join(" / ");
for (const setting of Object.keys(reports[0].settings).slice(1)) {
  console.log(`\n### ${setting}\n\n| Set | First page bytes | All pages bytes | Mean ms, HTTP/1.1 | Mean ms, HTTP/2 | p95 HTTP/1.1 | p95 HTTP/2 | Worst mean or p95 of six networks | Queries with over 10% more bytes | Queries over 10% slower, HTTP/1.1 | Files | Index bytes | Block rows |\n|---|${"---:|".repeat(12)}`);
  for (const { name, settings } of reports) {
    const [auto, own] = [settings.auto, settings[setting]];
    const ratio = (read) => pair((mix) => (read(own.mixes[mix]) / read(auto.mixes[mix])).toFixed(2));
    const worst = Math.max(...["typing", "lookup"].flatMap((mix) => Object.entries(own.mixes[mix].times).flatMap(([key, t]) =>
      ["mean", "p95"].map((m) => t[m] / auto.mixes[mix].times[key][m]))));
    const percent = (read) => pair((mix) => Math.round(100 * read(own.mixes[mix])) + "%");
    console.log("| " + [name, ratio((m) => m.first), ratio((m) => m.all),
      ...["mean", "p95"].flatMap((m) => ["h1", "h2"].map((p) => ratio((mix) => mix.times[p + " mobile"][m]))),
      worst.toFixed(2), percent((m) => m.over10), percent((m) => m.times["h1 mobile"].over10),
      `${auto.files.toLocaleString("en")} → ${own.files.toLocaleString("en")}`, (own.indexBytes / auto.indexBytes).toFixed(2),
      `${auto.blockRows} → ${own.blockRows}`].join(" | ") + " |");
  }
}
