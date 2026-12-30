// node --import ./capped.mjs trips-http.mjs <group> <dataset> <setting> <h1|h2>
// Checks the formula of trips.mjs against a local server that answers after 80 ms and shares 10 Mbps.
import { readFile } from "node:fs/promises";
import http from "node:http";
import http2 from "node:http2";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { datasets } from "./datasets.mjs";
import { openIndex } from "./index.mjs";
import { buildLibrary, readLibrary, workspace } from "./library.mjs";
import { mixes, resolve, sampleQueries } from "./queries.mjs";

const [, , group, name, setting, protocol] = process.argv;
const [excess, cap] = { auto: [], "excess 1": [1], "round trips": [{ excess: 1, trip: 100_000 }, 6] }[setting];
const [rtt, bytesPerMs, headers] = [80, 1250, 300];

const rows = await datasets[group][name]();
const index = await openIndex(rows);
const categories = index.categorized ? rows.map((row) => row.category) : undefined;
const queries = sampleQueries(index.texts, mixes.lookup, 100, 33, categories)
  .map((query) => resolve(index, query, 20, categories));
await index.close();
const work = await workspace(rows);
const built = await buildLibrary(work, "auto", excess);
globalThis.sdbCap = cap;

let free = 0;
async function answer(request, response) {
  const body = await readFile(join(built.dir, "public", request.url));
  await sleep(rtt);
  free = Math.max(free, performance.now()) + (body.length + headers) / bytesPerMs;
  await sleep(free - performance.now());
  response.end(body);
}
const server = (protocol === "h1" ? http : http2).createServer(answer);
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = "http://127.0.0.1:" + server.address().port;
const agent = new http.Agent({ keepAlive: true, maxSockets: 6 });
const session = protocol === "h2" && http2.connect(origin);
const collect = (stream, done, fail) => {
  const chunks = [];
  stream.on("data", (chunk) => chunks.push(chunk)).on("end", () => done(Buffer.concat(chunks))).on("error", fail);
};
const fetchFile = (path) => new Promise((done, fail) => session
  ? collect(session.request({ ":path": "/" + path.replace(/^\//, "") }), done, fail)
  : http.get(origin + "/" + path.replace(/^\//, ""), { agent }, (response) => collect(response, done, fail)).on("error", fail));

const sum = (values) => values.reduce((a, b) => a + b, 0);
const quantile = (values, q) => values.toSorted((a, b) => a - b)[Math.floor(values.length * q)];
const measured = [], formula = [];
// Only first pages count here, and trips.mjs has checked every page of these indexes.
await readLibrary(built, queries[0], 20, fetchFile);
for (const query of queries) {
  const [page] = await readLibrary(built, query, 20, fetchFile);
  measured.push(page.startMs + page.ms);
  formula.push(sum(page.waits.map((files) => Math.ceil(files.length / (session ? 1000 : 6)) * rtt
    + (sum(files) + headers * files.length) / bytesPerMs)));
}
session && session.close();
agent.destroy();
server.close();
await work.close();
const both = (read) => [measured, formula].map((times) => Math.round(read(times))).join(" / ");
console.log(`| ${name} | ${setting} | ${protocol} | ${both((t) => sum(t) / t.length)} | ${both((t) => quantile(t, 0.5))} | ${both((t) => quantile(t, 0.95))} |`);
