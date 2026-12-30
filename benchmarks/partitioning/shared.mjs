// node benchmarks/partitioning/shared.mjs <report of experiment.mjs>
// Added after the evaluation. How much of a shared file belongs to the list that a search wants?
import { readFile } from "node:fs/promises";
import { datasets } from "./datasets.mjs";
import { openIndex } from "./index.mjs";
import { mixes, resolve, sampleQueries } from "./queries.mjs";

const { name, auto, buckets, categorized } = JSON.parse(await readFile(process.argv[2]));
if (categorized) throw Error("Choose a set without a filter");
const index = await openIndex(await datasets.final[name]());
const queries = sampleQueries(index.texts, mixes.typing, 300, 22)
  .map((query) => resolve(index, query, 20)).filter(({ term, n }) => term && n <= auto);
const total = { queries: queries.length, shared: 0, alone: 0 };
for (const { term } of queries) {
  total.shared += await index.bucketSize(term, buckets, "auto", (_, n) => n <= auto);
  total.alone += (await index.sizes(term, [0])).get(0);
}
await index.close();
console.log(name, total);
