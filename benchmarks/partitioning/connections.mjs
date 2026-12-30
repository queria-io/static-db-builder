// node benchmarks/partitioning/connections.mjs <group> <dataset>
// First pages on warm connections, with six files at once as in HTTP/1.1 or any number as in HTTP/2.
// A formula on real reads, at 80 ms and 10 Mbps. Added after the evaluation.
import { datasets } from "./datasets.mjs";
import { openIndex } from "./index.mjs";
import { buildLibrary, readLibrary, workspace } from "./library.mjs";
import { mixes, resolve, sampleQueries } from "./queries.mjs";

const [, , group, name] = process.argv;
const rows = await datasets[group][name]();
const index = await openIndex(rows);
const categories = index.categorized ? rows.map((row) => row.category) : undefined;
const queries = Object.entries({ typing: 22, lookup: 33 }).flatMap(([mix, seed]) =>
  sampleQueries(index.texts, mixes[mix], 300, seed, categories)
    .map((query) => ({ mix, ...resolve(index, query, 20, categories) })));
await index.close();

const sum = (values) => values.reduce((a, b) => a + b, 0);
const quantile = (values, q) => values.toSorted((a, b) => a - b)[Math.floor(values.length * q)];
const time = (rounds, atOnce) => sum(rounds.map((files) =>
  Math.ceil(files.length / atOnce) * 80 + ((sum(files) + 300 * files.length) * 8) / 10_000));

const work = await workspace(rows);
for (const excess of [undefined, 1]) {
  const built = await buildLibrary(work, "auto", excess);
  const seen = new Map();
  for (const mix of ["typing", "lookup"]) {
    const waits = [];
    for (const query of queries.filter((query) => query.mix === mix)) {
      const key = JSON.stringify([query.text, query.category]);
      if (!seen.has(key)) seen.set(key, (await readLibrary(built, query, 20))[0].waits);
      waits.push(seen.get(key));
    }
    const [six, any] = [6, Infinity].map((atOnce) => waits.map((rounds) => time(rounds, atOnce)));
    const text = (times) => [sum(times) / 300, quantile(times, 0.5), quantile(times, 0.95)].map(Math.round).join(" / ");
    console.log(name, excess ? "excess 1" : "auto", mix, "mean / p50 / p95 ms: six at once", text(six), "any number", text(any));
  }
}
await work.close();
