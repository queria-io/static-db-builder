/**
 * Main Issue #134 experiment runner (real SDB Parquet V2+Zstd writer + real
 * `createClient` reader + controlled localhost HTTP/1.1 & HTTP/2 benchmark).
 *
 * Must be invoked with the in-memory writer hook:
 *   node --import ./research/shared-file-allocation/experiments/writer-hook.mjs \
 *     research/shared-file-allocation/experiments/run-study.mjs \
 *     --dataset=jp-addresses --out=research/shared-file-allocation/results/jp-addresses.json
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { contains } from "static-db-builder/engine/parquet";
import { csv } from "static-db-builder/source/csv";

import { buildQuerySuites, prepareDataset } from "./datasets.mjs";
import { NETWORK_PROFILES, createHttpTransport, percentile, startShapedServer } from "./http-bench.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

const STRATEGIES_B2 = [
  "auto-baseline",
  "fixed-thresh-32",
  "df-budget",
  "bucket-aware-budget",
  "sizing-excess1",
  "shared-only-unified",
  "unified-joint",
];

const STRATEGIES_B1 = [
  "auto-baseline",
  "bucket-aware-budget",
  "sizing-excess1",
  "shared-only-unified",
  "unified-joint",
];

const HTTP_STRATEGIES = [
  "auto-baseline",
  "bucket-aware-budget",
  "sizing-excess1",
  "shared-only-unified",
  "unified-joint",
];

const PAGE_SIZE = 20;

function makeHost(directory, budgetId) {
  return {
    delivery: "bundled",
    maxFiles: budgetId === "B1" ? 2000 : 95000,
    maxFile: 25 * 1024 * 1024,
    range: false,
    directory,
  };
}

function classifyPath(path) {
  if (/\/filters\//.test(path)) return "filters";
  if (/\/rare\//.test(path)) return "postings";
  if (/\/terms\//.test(path)) return "dictionary";
  return "manifest";
}

function round(v, d = 1) {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

async function measureFootprint(folder) {
  const entries = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
  const parts = { manifest: 0, dictionary: 0, postings: 0, filters: 0 };
  const counts = { manifest: 0, dictionary: 0, postings: 0, filters: 0 };
  let totalBytes = 0;
  for (const e of entries) {
    const full = join(e.parentPath, e.name);
    const sz = (await stat(full)).size;
    totalBytes += sz;
    const p = classifyPath(full);
    parts[p] += sz;
    counts[p]++;
  }
  const manifestRaw = await readFile(join(folder, "manifest.json"), "utf8");
  const manifest = JSON.parse(manifestRaw);
  const [chosenPostingRows] = Object.values(manifest.engines?.parquet?.metadata?.postingRows ?? {});
  return {
    files: entries.length,
    indexBytes: totalBytes,
    manifestBytes: Buffer.byteLength(manifestRaw),
    partBytes: parts,
    partFiles: counts,
    chosenPostingRows: chosenPostingRows ?? null,
    constrained: manifest.engines?.parquet?.metadata?.constrained ?? null,
  };
}

async function buildAndEvalLocal({ root, dataset, strategy, budgetId, suites }) {
  const buildDir = join(root, `${budgetId}_${strategy}`);
  const folder = join(buildDir, "public/sdb");
  const output = join(buildDir, "sdb.generated.ts");
  await rm(buildDir, { recursive: true, force: true });
  await mkdir(buildDir, { recursive: true });

  globalThis.__sdb134Strategy = strategy;
  globalThis.__sdb134Telemetry = {};

  const opts = {
    order: ["id"],
    normalize: ["nfkc", "lowercase"],
    postingRows: "auto",
    ...(dataset.filterColumn ? { filterBy: dataset.filterColumn } : {}),
  };

  const t0 = performance.now();
  await buildProject({
    source: csv({ items: dataset.csvPath }, { snapshotDir: join(buildDir, "cache") }),
    host: makeHost(folder, budgetId),
    output,
    indexes: { items: { find: contains("title", opts) } },
  });
  const buildMs = round(performance.now() - t0, 1);
  const telemetry = structuredClone(globalThis.__sdb134Telemetry ?? {});
  const footprint = await measureFootprint(folder);

  const { search } = await import(pathToFileURL(output).href + `?r=${Date.now()}_${Math.random()}`);

  async function evalMix(queries) {
    const details = [];
    for (const q of queries) {
      const partBytes = { manifest: 0, dictionary: 0, postings: 0, filters: 0 };
      const partReads = { manifest: 0, dictionary: 0, postings: 0, filters: 0 };
      let totalBytes = 0;
      let totalReads = 0;
      let active = 0;
      let inWave = false;
      let rounds = 0;

      const db = await createClient(search, {
        async files(path) {
          if (active === 0 && !inWave) {
            inWave = true;
            rounds++;
            queueMicrotask(() => {
              inWave = false;
            });
          }
          active++;
          const data = await readFile(join(buildDir, "public", path));
          active--;
          const p = classifyPath(path);
          partBytes[p] += data.length;
          partReads[p]++;
          totalBytes += data.length;
          totalReads++;
          return Uint8Array.from(data).buffer;
        },
      });
      const startupRounds = rounds;

      const ids = [];
      const pageCumBytes = [];
      let first = null;
      let cursor;
      do {
        const page = await db.items.find.page(q.term, {
          limit: PAGE_SIZE,
          ...(cursor ? { cursor } : {}),
          ...(q.where !== null ? { where: { [dataset.filterColumn]: q.where } } : {}),
        });
        const pageIds = page.rows.map((r) => Number(r.id));
        if (!first) {
          first = {
            totalBytes,
            partBytes: { ...partBytes },
            partReads: { ...partReads },
            reads: totalReads,
            rounds: rounds - startupRounds,
          };
        }
        pageCumBytes.push(totalBytes);
        ids.push(...pageIds);
        assert.ok(pageIds.length <= PAGE_SIZE, `${strategy}/${q.term}: page exceeded limit`);
        assert.equal(page.hasMore, ids.length < q.expected.length, `${strategy}/${q.term}: hasMore mismatch`);
        cursor = page.nextCursor;
      } while (cursor);

      // Strict 100% exact ID AND exact order check!
      assert.deepEqual(ids, q.expected, `${strategy}/${q.term}: exact ID or order mismatch`);

      details.push({
        term: q.term,
        where: q.where,
        bigrams: q.bigrams,
        matches: ids.length,
        pages: pageCumBytes.length,
        firstBytes: first.totalBytes,
        firstParts: first.partBytes,
        firstReads: first.reads,
        firstPartReads: first.partReads,
        firstRounds: first.rounds,
        fullBytes: totalBytes,
        fullParts: partBytes,
        fullReads: totalReads,
        fullRounds: rounds - startupRounds,
        pageCumBytes,
      });
    }

    const n = Math.max(1, details.length);
    const sum = (fn) => details.reduce((a, b) => a + fn(b), 0);
    const firstArr = details.map((d) => d.firstBytes).sort((a, b) => a - b);
    const fullArr = details.map((d) => d.fullBytes).sort((a, b) => a - b);
    return {
      summary: {
        queries: details.length,
        firstBytesTotal: sum((d) => d.firstBytes),
        firstBytesMean: Math.round(sum((d) => d.firstBytes) / n),
        firstBytesP50: Math.round(percentile(firstArr, 50)),
        firstBytesP95: Math.round(percentile(firstArr, 95)),
        firstManifestTotal: sum((d) => d.firstParts.manifest),
        firstDictTotal: sum((d) => d.firstParts.dictionary),
        firstPostingTotal: sum((d) => d.firstParts.postings),
        firstFilterTotal: sum((d) => d.firstParts.filters),
        firstReadsTotal: sum((d) => d.firstReads),
        firstDictReadsTotal: sum((d) => d.firstPartReads.dictionary),
        firstPostingReadsTotal: sum((d) => d.firstPartReads.postings),
        firstRoundsMean: round(sum((d) => d.firstRounds) / n, 2),
        fullBytesTotal: sum((d) => d.fullBytes),
        fullBytesMean: Math.round(sum((d) => d.fullBytes) / n),
        fullBytesP95: Math.round(percentile(fullArr, 95)),
        fullReadsTotal: sum((d) => d.fullReads),
        fullRoundsMean: round(sum((d) => d.fullRounds) / n, 2),
      },
      details,
    };
  }

  const typing = await evalMix(suites.typing);
  const lookup = await evalMix(suites.lookup);
  const filtered = suites.filtered.length ? await evalMix(suites.filtered) : null;

  return {
    strategy,
    budgetId,
    buildDir,
    search,
    buildMs,
    footprint,
    telemetry,
    mixes: {
      typing: typing.summary,
      lookup: lookup.summary,
      ...(filtered ? { filtered: filtered.summary } : {}),
    },
    details: {
      typing: typing.details,
      lookup: lookup.details,
      ...(filtered ? { filtered: filtered.details } : {}),
    },
  };
}

/** Computes page-level worst regression and % queries > 10% worse vs auto-baseline. */
function computePageRegressions(candDetails, baseDetails) {
  let worstFirst = { ratio: 0, term: null, candBytes: 0, baseBytes: 0 };
  let worstAnyPage = { ratio: 0, term: null, page: 0, candBytes: 0, baseBytes: 0 };
  let firstOver10 = 0;
  let anyPageOver10 = 0;
  for (let i = 0; i < candDetails.length; i++) {
    const c = candDetails[i];
    const b = baseDetails[i];
    const r1 = c.firstBytes / Math.max(1, b.firstBytes);
    if (r1 > 1.1) firstOver10++;
    if (r1 > worstFirst.ratio) {
      worstFirst = { ratio: round(r1, 3), term: c.term, candBytes: c.firstBytes, baseBytes: b.firstBytes };
    }
    let queryOver10 = false;
    const len = Math.min(c.pageCumBytes.length, b.pageCumBytes.length);
    for (let p = 0; p < len; p++) {
      const rp = c.pageCumBytes[p] / Math.max(1, b.pageCumBytes[p]);
      if (rp > 1.1) queryOver10 = true;
      if (rp > worstAnyPage.ratio) {
        worstAnyPage = {
          ratio: round(rp, 3),
          term: c.term,
          page: p + 1,
          candBytes: c.pageCumBytes[p],
          baseBytes: b.pageCumBytes[p],
        };
      }
    }
    if (queryOver10) anyPageOver10++;
  }
  const n = Math.max(1, candDetails.length);
  return {
    firstPagePctOver10: round((firstOver10 / n) * 100, 1),
    anyPagePctOver10: round((anyPageOver10 / n) * 100, 1),
    worstFirst,
    worstAnyPage,
  };
}

/** Stratified 20-query subset per mix for controlled localhost HTTP/1.1 & HTTP/2 trials. */
function selectHttpSample(queries, count = 20) {
  const sorted = [...queries].sort((a, b) => a.matches - b.matches || a.bigrams - b.bigrams);
  const picked = [];
  for (let i = 0; i < count && i < sorted.length; i++) {
    const idx = Math.floor((i * sorted.length) / count);
    picked.push(sorted[idx]);
  }
  return picked;
}

async function runHttpBench(candidatesByStrategy, suites) {
  const typingSample = selectHttpSample(suites.typing, 20);
  const lookupSample = selectHttpSample(suites.lookup, 20);
  const trials = 4; // 1 warm-up discarded + 3 measured alternating trials
  const results = {};

  for (const profile of NETWORK_PROFILES) {
    console.log(`[134] HTTP profile ${profile.id}...`);
    const servers = new Map();
    for (const s of HTTP_STRATEGIES) {
      const c = candidatesByStrategy.get(s);
      servers.set(s, await startShapedServer(join(c.buildDir, "public"), profile));
    }

    const perStrategy = {};
    for (const s of HTTP_STRATEGIES) {
      perStrategy[s] = {
        typingMs: [],
        lookupMs: [],
        typingReqs: 0,
        lookupReqs: 0,
        typingPayload: 0,
        lookupPayload: 0,
        typingHeaderEst: 0,
        lookupHeaderEst: 0,
      };
    }

    try {
      for (let t = 0; t < trials; t++) {
        const order = t % 2 === 0 ? HTTP_STRATEGIES : [...HTTP_STRATEGIES].reverse();
        for (const s of order) {
          const cand = candidatesByStrategy.get(s);
          const srv = servers.get(s);
          for (const [mixName, sample] of [
            ["typing", typingSample],
            ["lookup", lookupSample],
          ]) {
            const transport = createHttpTransport(srv, profile);
            try {
              for (const q of sample) {
                const start = performance.now();
                const db = await createClient(cand.search, { files: transport.fetchFile });
                await db.items.find.page(q.term, { limit: PAGE_SIZE });
                const elapsed = performance.now() - start;
                if (t > 0) perStrategy[s][mixName + "Ms"].push(elapsed);
              }
              if (t === 1) {
                perStrategy[s][mixName + "Reqs"] = transport.stats.requests;
                perStrategy[s][mixName + "Payload"] = transport.stats.payloadBytes;
                perStrategy[s][mixName + "HeaderEst"] = transport.stats.headerBytesEst;
              }
            } finally {
              await transport.close();
            }
          }
        }
      }
    } finally {
      for (const srv of servers.values()) await srv.close();
    }

    const measuredTrials = trials - 1;
    const summaryCandidates = {};
    for (const s of HTTP_STRATEGIES) {
      const st = perStrategy[s];
      st.typingMs.sort((a, b) => a - b);
      st.lookupMs.sort((a, b) => a - b);
      summaryCandidates[s] = {
        typing: {
          p50Ms: percentile(st.typingMs, 50),
          p95Ms: percentile(st.typingMs, 95),
          p99Ms: percentile(st.typingMs, 99),
          meanMs: round(st.typingMs.reduce((a, b) => a + b, 0) / st.typingMs.length, 1),
          requestsPerTrial: st.typingReqs,
          payloadBytesPerTrial: st.typingPayload,
          headerBytesEstPerTrial: st.typingHeaderEst,
        },
        lookup: {
          p50Ms: percentile(st.lookupMs, 50),
          p95Ms: percentile(st.lookupMs, 95),
          p99Ms: percentile(st.lookupMs, 99),
          meanMs: round(st.lookupMs.reduce((a, b) => a + b, 0) / st.lookupMs.length, 1),
          requestsPerTrial: st.lookupReqs,
          payloadBytesPerTrial: st.lookupPayload,
          headerBytesEstPerTrial: st.lookupHeaderEst,
        },
      };
    }

    results[profile.id] = {
      profile,
      measuredTrials,
      queriesPerMix: typingSample.length,
      candidates: summaryCandidates,
    };
  }
  return results;
}

async function main() {
  const args = Object.fromEntries(
    process.argv.slice(2).map((a) => {
      const [k, v] = a.replace(/^--/, "").split("=");
      return [k, v ?? true];
    }),
  );
  const datasetId = String(args.dataset || "jp-addresses");
  const outPath = String(args.out || `research/shared-file-allocation/results/${datasetId}.json`);
  const b1Only = Boolean(args["b1-only"]);

  const workDir = await mkdtemp(join(tmpdir(), `sdb134-${datasetId}-`));
  await mkdir(join(workDir, "node_modules"), { recursive: true });
  await symlink(REPO_ROOT, join(workDir, "node_modules/static-db-builder"), "junction");

  try {
    console.log(`[134] Preparing dataset ${datasetId}...`);
    const dataset = await prepareDataset(datasetId, workDir);
    const suites = buildQuerySuites(dataset);
    console.log(
      `[134] ${datasetId}: rows=${dataset.rowCount}, bigrams=${dataset.distinctBigrams}, typing=${suites.typing.length}, lookup=${suites.lookup.length}, filtered=${suites.filtered.length}`,
    );

    if (b1Only) {
      const existing = JSON.parse(await readFile(outPath, "utf8"));
      const b1Summary = {};
      for (const strategy of STRATEGIES_B1) {
        console.log(`[134] [${datasetId}] B1-only (maxFiles=2000) building & evaluating ${strategy}...`);
        const res = await buildAndEvalLocal({ root: workDir, dataset, strategy, budgetId: "B1", suites });
        b1Summary[strategy] = {
          strategy,
          budgetId: "B1",
          buildMs: res.buildMs,
          footprint: res.footprint,
          telemetry: res.telemetry,
          mixes: res.mixes,
        };
      }
      existing.budgets.B1 = b1Summary;
      existing.generatedAt = new Date().toISOString();
      await writeFile(outPath, JSON.stringify(existing, null, 2) + "\n", "utf8");
      console.log(`[134] Updated B1 in ${outPath}`);
      return;
    }

    const b2Results = new Map();
    for (const strategy of STRATEGIES_B2) {
      console.log(`[134] [${datasetId}] B2 building & evaluating ${strategy}...`);
      const res = await buildAndEvalLocal({ root: workDir, dataset, strategy, budgetId: "B2", suites });
      b2Results.set(strategy, res);
    }

    const baseB2 = b2Results.get("auto-baseline");
    const b2Summary = {};
    for (const [strategy, res] of b2Results.entries()) {
      b2Summary[strategy] = {
        strategy,
        budgetId: "B2",
        buildMs: res.buildMs,
        footprint: res.footprint,
        telemetry: res.telemetry,
        mixes: res.mixes,
        regressionsVsAuto: {
          typing: computePageRegressions(res.details.typing, baseB2.details.typing),
          lookup: computePageRegressions(res.details.lookup, baseB2.details.lookup),
          ...(res.details.filtered
            ? { filtered: computePageRegressions(res.details.filtered, baseB2.details.filtered) }
            : {}),
        },
      };
    }

    console.log(`[134] [${datasetId}] Running controlled localhost HTTP/1.1 & HTTP/2 benchmarks...`);
    const httpBench = await runHttpBench(b2Results, suites);

    const b1Summary = {};
    for (const strategy of STRATEGIES_B1) {
      console.log(`[134] [${datasetId}] B1 (maxFiles=2000) building & evaluating ${strategy}...`);
      const res = await buildAndEvalLocal({ root: workDir, dataset, strategy, budgetId: "B1", suites });
      b1Summary[strategy] = {
        strategy,
        budgetId: "B1",
        buildMs: res.buildMs,
        footprint: res.footprint,
        telemetry: res.telemetry,
        mixes: res.mixes,
      };
    }

    const report = {
      generatedAt: new Date().toISOString(),
      dataset: {
        id: dataset.id,
        role: dataset.role,
        label: dataset.label,
        url: dataset.url,
        rowCount: dataset.rowCount,
        columns: dataset.columns,
        filterColumn: dataset.filterColumn,
        distinctBigrams: dataset.distinctBigrams,
        sha256: dataset.sha256,
      },
      queryCounts: {
        typing: suites.typing.length,
        lookup: suites.lookup.length,
        filtered: suites.filtered.length,
      },
      budgets: {
        B2: b2Summary,
        B1: b1Summary,
      },
      httpBench,
    };

    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log(`[134] Wrote ${outPath}`);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

await main();
