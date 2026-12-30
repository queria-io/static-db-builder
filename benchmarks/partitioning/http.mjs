// node benchmarks/partitioning/http.mjs <report of experiment.mjs> <new report>
//
// Repeats the first pages of a report over HTTP, against a server that waits one round trip and
// then shares its bandwidth between responses. Compares the times with latency().
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { latency } from "./model.mjs";

const [, , input, output] = process.argv;
const { name, rules, networks } = JSON.parse(await readFile(input));
const quantile = (values, q) => values.toSorted((a, b) => a - b)[Math.floor(values.length * q)];
const median = (values) => quantile(values, 0.5);
const chunk = Buffer.alloc(4096, 1);

async function serve({ rtt, mbps }) {
  let free = 0;
  const server = createServer(async (request, response) => {
    let left = Number(request.url.slice(1));
    response.writeHead(200, { "content-length": left });
    await sleep(rtt);
    while (left > 0) {
      const bytes = Math.min(left, chunk.length);
      free = Math.max(free, performance.now()) + (bytes * 8) / (mbps * 1000);
      if (free - performance.now() > 1) await sleep(free - performance.now());
      response.write(chunk.subarray(0, bytes));
      left -= bytes;
    }
    response.end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() };
}

const runs = 3;
const traced = Object.entries(rules).filter(([, { traces }]) => traces);
// Each pair of network and rule has a server of its own, so the pairs can run side by side.
async function measure(network, traces) {
  const { url, close } = await serve(network);
  const get = async (bytes) => (await (await fetch(url + bytes)).arrayBuffer()).byteLength;
  const searches = traces.map((waits) => waits.map((files) => files.filter(Boolean)).filter((files) => files.length));
  await Promise.all(Array.from({ length: 32 }, () => get(1)));
  const times = searches.map(() => []);
  for (let run = 0; run < runs; run++)
    for (const [i, waits] of searches.entries()) {
      const start = performance.now();
      for (const files of waits) await Promise.all(files.map(get));
      times[i].push(performance.now() - start);
    }
  close();
  const real = times.map(median);
  const model = searches.map((waits) => latency(waits, network));
  const off = real.map((ms, i) => (ms ? Math.abs(ms - model[i]) / ms : 0));
  const both = (q) => ({ measured: Math.round(quantile(real, q)), model: Math.round(quantile(model, q)) });
  return { p50: both(0.5), p95: both(0.95), errorP50: +median(off).toFixed(3), errorP95: +quantile(off, 0.95).toFixed(3) };
}
const all = (pairs, make) => Promise.all(pairs.map(async ([key, value]) => [key, await make(value)])).then(Object.fromEntries);
const report = { name, runs, searches: traced[0][1].traces.length, networks: await all(Object.entries(networks),
  (network) => all(traced, ({ traces }) => measure(network, traces))) };
await writeFile(output, JSON.stringify(report, null, 1) + "\n", { flag: "wx" });
