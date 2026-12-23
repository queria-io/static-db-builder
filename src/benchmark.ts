import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import type { SourceConfig } from "./sources/source.js";
import { build, type BuildConfig } from "./build.js";
import { prefix } from "./target.js";

type Input = { q: string; limit: number; where?: Record<string, string>; expected?: string[] };
export type Comparison = {
  index: string;
  id: string;
  candidates: Record<string, string>; // browser-safe modules, one default declaration each
  inputs: Input[];
  delayMs?: number;
};
type Hit = { row: Record<string, unknown> };

export function assess(input: Input, hits: Hit[], id: string) {
  const ids = hits.map((hit) => hit.row[id]);
  const errors = [];
  if (ids.some((key) => typeof key !== "string" || !key)) errors.push("missing string id");
  if (ids.length !== new Set(ids).size) errors.push("duplicate id");
  if (hits.length > input.limit) errors.push("limit");
  if (hits.some((hit) => Object.entries(input.where ?? {}).some(([k, v]) => hit.row[k] !== v)))
    errors.push("where");
  // Optional known positives / negatives. Do not grade ranking.
  if (
    input.expected &&
    JSON.stringify([...ids].sort()) !== JSON.stringify([...input.expected].sort())
  )
    errors.push("expected set");
  return { ids, errors };
}

const gzip = (data: Uint8Array) => gzipSync(data, { level: 9 }).length;

async function reader(path: string, index: string) {
  const { build: bundle } = await import("esbuild");
  const client = fileURLToPath(new URL("./client.js", import.meta.url));
  const result = await bundle({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import {createClient} from ${JSON.stringify(client)};
        import engine from ${JSON.stringify(path)};
        export async function search(destination, {q,limit,where}) {
          const baseURL = new URL(".",import.meta.url).href;
          const name = ${JSON.stringify(index)};
          const db = await createClient({indexes:{[name]:engine},destination},{
            baseURL, files: async path => {
              const response = await fetch(new URL(path,baseURL));
              if (!response.ok) throw Error(path);
              return response.arrayBuffer();
            }
          });
          return db[name].search(q,{limit,where});
        }`,
    },
    platform: "browser",
    format: "esm",
    bundle: true,
    minify: true,
    write: false,
  });
  return Buffer.from(result.outputFiles[0].contents);
}

function totals(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  return {
    total: values.reduce((a, b) => a + b, 0),
    p50: sorted[Math.ceil(values.length * 0.5) - 1],
    p95: sorted[Math.ceil(values.length * 0.95) - 1],
  };
}

type Trace = { bytes: number; requests: number; stages: number };
export async function benchmark(
  settings: SourceConfig & Pick<BuildConfig<unknown>, "destination">,
  config: Comparison,
) {
  if (
    !config?.inputs?.length ||
    !config.index ||
    !config.id ||
    Object.keys(config.candidates ?? {}).length < 2
  )
    throw Error("Export benchmark with index, id, inputs and at least two candidate modules");
  const { inputs, index, id, delayMs = 0 } = config;
  if (
    !Number.isFinite(delayMs) ||
    delayMs < 0 ||
    inputs.some((i) => typeof i.q !== "string" || !Number.isSafeInteger(i.limit) || i.limit < 1)
  )
    throw Error("Invalid benchmark inputs or delay");
  const { chromium } = await import("playwright-core");
  const root = await mkdtemp(join(tmpdir(), "sdb-benchmark-"));
  const traces = new Map<string, Trace>();
  const runtime = new Map<string, number>();
  const { destination } = settings;
  const source = {
    source: settings.source,
    table: settings.table,
    schema: settings.schema,
  } as SourceConfig;
  // Cold trials have distinct URL roots. Include native imports/fetches outside SDB.
  const server = createServer(async (req, res) => {
    const path = req.url?.split("?")[0] ?? "";
    if (path === "/") {
      res.setHeader("Content-Type", "text/html");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self' 'unsafe-eval'; img-src data:",
      );
      res.end('<!doctype html><link rel="icon" href="data:,">');
      return;
    }
    const [, candidate, trial, ...parts] = path.split("/");
    const trace = traces.get(candidate + "/" + trial);
    if (!trace || parts.some((p) => !p || !/^[\w.-]+$/.test(p) || /^\.+$/.test(p))) {
      res.writeHead(404).end();
      return;
    }
    const file = parts.join("/");
    const stage = trace.stages + 1;
    try {
      const body =
        file === "__reader.js"
          ? bundles[Number(candidate)]
          : await readFile(join(root, candidate, file));
      trace.requests++;
      trace.bytes += body.length;
      // Include separately loaded runtimes, including compressed wasm.* assets.
      if (
        (/\.(m?js|wasm)$/.test(file) || /(^|\/)wasm\./.test(file)) &&
        !runtime.has(candidate + "/" + file)
      )
        runtime.set(
          candidate + "/" + file,
          body[0] === 0x1f && body[1] === 0x8b ? body.length : gzip(body),
        );
      res.setHeader(
        "Content-Type",
        file.endsWith(".js")
          ? "text/javascript"
          : file.endsWith(".wasm")
            ? "application/wasm"
            : "application/octet-stream",
      );
      setTimeout(() => {
        res.end(body);
        trace.stages = Math.max(trace.stages, stage);
      }, delayMs);
    } catch {
      res.writeHead(404).end();
    }
  });
  const bundles: Buffer[] = [];
  const names = Object.keys(config.candidates);
  const builds = [];
  let browser;
  try {
    let version;
    for (const [n, name] of names.entries()) {
      const path = resolve(config.candidates[name]);
      const engine = (await import(pathToFileURL(path).href)).default;
      const outDir = join(root, String(n));
      const start = performance.now();
      const { count, bytes } = await build({
        ...source,
        destination,
        indexes: { [index]: engine },
        outDir,
      });
      const ms = performance.now() - start;
      const manifest = JSON.parse(
        await readFile(join(outDir, prefix(destination), destination.manifest), "utf8"),
      );
      if (!manifest.version || (n && version !== manifest.version))
        throw Error("Different benchmark input versions");
      version = manifest.version;
      builds.push({
        name,
        layout: manifest.engines[engine.engine.name]?.metadata?.[index]?.layout,
        indexBytes: bytes,
        files: count,
        buildMs: ms,
      });
      bundles.push(await reader(path, index));
    }
    await new Promise<void>((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("Missing benchmark port");
    browser = await chromium.launch({ executablePath: process.env.CHROME });
    const tab = await browser.newPage();
    await tab.goto("http://127.0.0.1:" + addr.port);
    const runs: {
      input: Input;
      answers: (Trace & ReturnType<typeof assess> & { ms: number })[];
    }[] = [];
    for (const [i, input] of inputs.entries()) {
      const answers = [];
      for (let k = 0; k < names.length; k++) {
        const n = (i + k) % names.length;
        const key = n + "/" + i;
        const trace = { bytes: 0, requests: 0, stages: 0 };
        traces.set(key, trace);
        const { ms, hits } = await tab.evaluate(
          async ({ input, key, destination }) => {
            const frame = document.createElement("iframe");
            document.body.append(frame);
            try {
              const context = frame.contentWindow as Window & typeof globalThis;
              const load = context.Function("url", "return import(url)");
              const start = performance.now();
              const mod = await load(new URL(key + "/__reader.js", location.href).href);
              const hits: Hit[] = await mod.search(destination, input);
              return { hits, ms: performance.now() - start };
            } finally {
              frame.remove();
            }
          },
          { input, key, destination },
        );
        answers[n] = { ...trace, ms, ...assess(input, hits, id) };
      }
      runs.push({ input, answers });
    }
    const candidates = builds.map((b, n) => {
      const values = runs.map((r) => r.answers[n]);
      const failures = runs.flatMap(({ input, answers }) =>
        answers[n].errors.length ? [{ input, errors: answers[n].errors }] : [],
      );
      return {
        ...b,
        passed: !failures.length,
        failures,
        readerGzip: gzip(bundles[n]),
        loadedCodeGzip: [...runtime].reduce(
          (sum, [key, size]) => sum + (key.startsWith(n + "/") ? size : 0),
          0,
        ),
        reads: totals(values.map((v) => v.requests)),
        bytes: totals(values.map((v) => v.bytes)),
        estimatedStages: totals(values.map((v) => v.stages)),
        ms: totals(values.map((v) => v.ms)),
        samples: values.map(({ ms, requests, bytes, stages }) => ({
          ms,
          requests,
          bytes,
          estimatedStages: stages,
        })),
      };
    });
    const differences = runs
      .filter(({ answers }) => new Set(answers.map((a) => JSON.stringify(a.ids))).size > 1)
      .map(({ input, answers }) => ({
        input,
        ids: Object.fromEntries(answers.map((a, n) => [names[n], a.ids])),
      }));
    return { version, delayMs, queries: inputs.length, candidates, differences };
  } finally {
    server.close();
    await browser?.close();
    await rm(root, { recursive: true, force: true });
  }
}
