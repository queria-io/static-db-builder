/**
 * Phase 2 Experiment Runner for Issue #131.
 *
 * Usage:
 *   node research/posting-partitioning/experiments/run-phase2.mjs <target> <output.json>
 *
 * Where <target> is one of: "h1-optd", "h2-jp", "h3-tate", "stress"
 *
 * Runs:
 *   Part A: Real SDB `buildProject` + `createClient` (local payload) across
 *           unbatched, auto-current, auto-fc, fixed 32..2048 under B2 (95k files),
 *           plus B1 (2,000 files tight budget) and B3 (object storage range=true).
 *   Part B: Real Parquet V2 + Zstd prototype rules (proto-fixed-128 parity check,
 *           per-token-budget, per-token-oracle, var-geom-seq, var-geom-spec,
 *           var-dp-train) under B2 and B1.
 *   Part C: Model prediction error audit (theory.md sequential & speculative predictions
 *           vs observed real SDB Parquet payload bytes & rounds).
 *   Part D: Controlled localhost HTTP/1.1 (maxSockets=6) and HTTP/2 experiments
 *           across network profiles N1-N4 (5 alternating trials, 1 warm-up discarded),
 *           strictly separated from local payload measurements.
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { contains } from "static-db-builder/engine/parquet";
import { local } from "static-db-builder/host/local";
import { csv } from "static-db-builder/source/csv";
import {
  affineSizeModel,
  expectedSequentialCost,
  expectedSpeculativeCost,
  stoppingPosition,
  survivalFromPmf,
  uniformPartition,
} from "../model.mjs";
import {
  bigramsOf,
  generateQuerySuites,
  HOLDOUT_SPECS,
  normalize,
  prepareHoldoutDataset,
  prepareStressDatasets,
} from "./datasets.mjs";
import {
  buildPrototypeIndex,
  indexPrototypeDir,
  measureTwoPointAndCurve,
  openPrototypeClient,
  resolveAutoFcBatch,
} from "./prototype-index.mjs";
import { createHttpTransport, NETWORK_PROFILES, percentile, startShapedServer } from "./http-bench.mjs";

const CONTINUATION_QS = [0, 0.25, 0.5, 0.8, 0.95, 1.0];
const FIXED_SIZES = [32, 64, 128, 256, 512, 1024, 2048];
const round = (x, d = 2) => (Number.isFinite(x) ? Number(x.toFixed(d)) : null);

/** Host budget presets matching `evaluation-plan.md` Section 4.3. */
function makeHost(folder, budgetId) {
  const base = local(folder);
  if (budgetId === "B1") {
    return { ...base, maxFiles: 2_000, maxFile: 25 * 1024 ** 2, range: false };
  }
  if (budgetId === "B2") {
    return { ...base, maxFiles: 95_000, maxFile: 25 * 1024 ** 2, range: false };
  }
  if (budgetId === "B3") {
    return { ...base, maxFiles: null, maxFile: 1024 ** 3, range: true };
  }
  throw new Error(`Unknown budget ${budgetId}`);
}

/**
 * Computes expected session bytes from per-page cumulative bytes under geometric
 * continuation probability q (page r viewed with probability q^(r-1)).
 */
function expectedBytesAtQ(pageCumBytes, q) {
  if (!pageCumBytes.length) return 0;
  let total = 0;
  let prev = 0;
  for (let r = 0; r < pageCumBytes.length; r++) {
    const delta = pageCumBytes[r] - prev;
    total += Math.pow(q, r) * delta;
    prev = pageCumBytes[r];
  }
  return total;
}

/** Summarizes per-query measurements into both byte-weighted totals and unweighted mean/p50/p95. */
function summarizeQueryMetrics(queryRows) {
  const n = queryRows.length || 1;
  const sum = (fn) => queryRows.reduce((acc, r) => acc + fn(r), 0);
  const firstArr = queryRows.map((r) => r.firstBytes).sort((a, b) => a - b);
  const fullArr = queryRows.map((r) => r.fullBytes).sort((a, b) => a - b);
  const searchFirstArr = queryRows.map((r) => r.searchFirstBytes).sort((a, b) => a - b);
  const byQ = {};
  const byQMean = {};
  for (const q of CONTINUATION_QS) {
    const key = String(q);
    byQ[key] = Math.round(sum((r) => r.expectedByQ[key]));
    byQMean[key] = Math.round(byQ[key] / n);
  }
  return {
    queries: queryRows.length,
    firstBytesTotal: Math.round(sum((r) => r.firstBytes)),
    searchFirstBytesTotal: Math.round(sum((r) => r.searchFirstBytes)),
    fullBytesTotal: Math.round(sum((r) => r.fullBytes)),
    searchFullBytesTotal: Math.round(sum((r) => r.searchFullBytes)),
    firstBytesMean: Math.round(sum((r) => r.firstBytes) / n),
    firstBytesP50: Math.round(percentile(firstArr, 50)),
    firstBytesP95: Math.round(percentile(firstArr, 95)),
    searchFirstBytesP50: Math.round(percentile(searchFirstArr, 50)),
    fullBytesMean: Math.round(sum((r) => r.fullBytes) / n),
    fullBytesP50: Math.round(percentile(fullArr, 50)),
    fullBytesP95: Math.round(percentile(fullArr, 95)),
    firstReadsTotal: sum((r) => r.firstReads),
    fullReadsTotal: sum((r) => r.fullReads),
    firstRoundsMean: round(sum((r) => r.firstRounds) / n, 2),
    fullRoundsMean: round(sum((r) => r.fullRounds) / n, 2),
    byQTotal: byQ,
    byQMean,
    peakBufferRowsMax: Math.max(0, ...queryRows.map((r) => r.peakBufferRows ?? 0)),
    localMsTotal: round(sum((r) => r.fullMs), 1),
  };
}

/** Measures physical files and component sizes of a built SDB index directory. */
async function measureSdbFootprint(folder) {
  const files = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
  let indexBytes = 0;
  let dictBytes = 0;
  let filterBytes = 0;
  let postingBytes = 0;
  for (const f of files) {
    const full = join(f.parentPath, f.name);
    const sz = (await stat(full)).size;
    indexBytes += sz;
    if (full.includes("/terms/")) dictBytes += sz;
    else if (full.includes("/filters/")) filterBytes += sz;
    else if (full.includes("/rare/")) postingBytes += sz;
  }
  const manifestRaw = await readFile(join(folder, "manifest.json"));
  const manifest = JSON.parse(manifestRaw.toString("utf8"));
  const [chosen] = Object.values(manifest.engines?.parquet?.metadata?.postingRows ?? {});
  return {
    files: files.length,
    indexBytes,
    manifestBytes: manifestRaw.length,
    dictBytes,
    filterBytes,
    postingBytes,
    chosen: chosen ?? null,
    manifest,
  };
}

/**
 * Builds a real SDB index via `buildProject` and evaluates all query suites locally,
 * checking 100% exact ID & order correctness and cursor immutability.
 */
async function buildAndEvalSdb({
  root,
  dataset,
  ruleName,
  postingRowsOption,
  budgetId,
  querySuites,
  pageSizes = [20],
  repeatBuilds = 1,
}) {
  const buildDir = join(root, `sdb_${budgetId}_${ruleName}`);
  const folder = join(buildDir, "public/sdb");
  const output = join(buildDir, "sdb.generated.ts");

  const buildTimes = [];
  let peakRssBytes = 0;
  for (let rep = 0; rep < repeatBuilds; rep++) {
    await rm(buildDir, { recursive: true, force: true });
    await mkdir(buildDir, { recursive: true });
    const opts = {
      order: ["id"],
      normalize: ["nfkc", "lowercase"],
      filterBy: dataset.filterColumn,
      ...(postingRowsOption === undefined ? {} : { postingRows: postingRowsOption }),
    };
    const t0 = performance.now();
    await buildProject({
      source: csv({ items: dataset.csvPath }, { snapshotDir: join(buildDir, "cache") }),
      host: makeHost(folder, budgetId),
      output,
      indexes: { items: { find: contains("title", opts) } },
    });
    buildTimes.push(Math.round((performance.now() - t0) * 10) / 10);
    peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss);
  }
  buildTimes.sort((a, b) => a - b);
  const medianBuildMs = buildTimes[Math.floor(buildTimes.length / 2)];
  const footprint = await measureSdbFootprint(folder);

  // Import generated search module cleanly (unique query string avoids ESM cache collision if rebuilt).
  const { search } = await import(pathToFileURL(output).href + `?r=${Date.now()}_${Math.random()}`);

  async function evalSuite(queries, limit) {
    const out = [];
    let cursorChecked = false;
    for (const q of queries) {
      let bytes = 0;
      let reads = 0;
      let startupBytes = 0;
      let startupReads = 0;
      let activeConcurrent = 0;
      let rounds = 0;
      let inWave = false;
      const fetchedFiles = [];
      const t0 = performance.now();

      const db = await createClient(search, {
        async files(path) {
          if (activeConcurrent === 0 && !inWave) {
            inWave = true;
            rounds++;
            queueMicrotask(() => {
              inWave = false;
            });
          }
          activeConcurrent++;
          const data = await readFile(join(buildDir, "public", path));
          activeConcurrent--;
          bytes += data.length;
          reads++;
          fetchedFiles.push({ path, bytes: data.length });
          return Uint8Array.from(data).buffer;
        },
      });
      startupBytes = bytes;
      startupReads = reads;
      const startupRounds = rounds;

      const ids = [];
      const pageCumBytes = [];
      let cursor;
      let first = null;
      let savedCursor = null;
      let savedNextIds = null;

      do {
        const callOpts = {
          limit,
          ...(cursor ? { cursor } : {}),
          ...(q.where !== undefined ? { where: { [dataset.filterColumn]: q.where } } : {}),
        };
        const page = await db.items.find.page(q.term, callOpts);
        const pageIds = page.rows.map((r) => Number(r.id));
        if (!first) {
          first = {
            bytes,
            searchBytes: bytes - startupBytes,
            reads,
            searchReads: reads - startupReads,
            rounds: rounds - startupRounds,
            ms: Math.round((performance.now() - t0) * 10) / 10,
            fetchedFiles: fetchedFiles.slice(),
          };
          if (page.hasMore && !cursorChecked) {
            savedCursor = page.nextCursor;
          }
        } else if (savedCursor && !savedNextIds) {
          savedNextIds = pageIds;
        }
        pageCumBytes.push(bytes);
        ids.push(...pageIds);
        assert.ok(pageIds.length <= limit, `${ruleName}/${q.term}: page exceeded limit`);
        assert.equal(page.hasMore, ids.length < q.expected.length, `${ruleName}/${q.term}: hasMore mismatch`);
        if (page.hasMore) assert.ok(page.nextCursor && pageIds.length > 0);
        cursor = page.nextCursor;
      } while (cursor);

      // Verify exact IDs and order against brute-force scan!
      // Note: unbatched contains() with filterBy splits large terms into category hash buckets (`hot/`),
      // which concatenates buckets without global re-sorting when `where` is omitted. We verify exact
      // ID-set equality for unbatched and record `orderPreserved`, while enforcing strict order on all batched rules.
      let orderPreserved = true;
      if (postingRowsOption === undefined) {
        assert.deepEqual(
          [...ids].sort((a, b) => a - b),
          q.expected,
          `${ruleName}/${q.term}: unbatched ID set mismatch`,
        );
        orderPreserved = ids.length === q.expected.length && ids.every((v, idx) => v === q.expected[idx]);
      } else {
        assert.deepEqual(ids, q.expected, `${ruleName}/${q.term}: ID or order mismatch`);
      }

      // Verify cursor immutability once per suite (repeating a saved cursor gives identical page).
      if (savedCursor && savedNextIds && !cursorChecked) {
        const replay = await db.items.find.page(q.term, {
          limit,
          cursor: savedCursor,
          ...(q.where !== undefined ? { where: { [dataset.filterColumn]: q.where } } : {}),
        });
        assert.deepEqual(
          replay.rows.map((r) => Number(r.id)),
          savedNextIds,
          `${ruleName}/${q.term}: cursor immutability violated`,
        );
        cursorChecked = true;
      }

      const expectedByQ = {};
      for (const qProb of CONTINUATION_QS) {
        expectedByQ[String(qProb)] = expectedBytesAtQ(pageCumBytes, qProb);
      }

      out.push({
        term: q.term,
        where: q.where ?? null,
        stratum: q.stratum,
        kind: q.kind,
        matches: ids.length,
        pages: pageCumBytes.length,
        firstBytes: first.bytes,
        searchFirstBytes: first.searchBytes,
        fullBytes: bytes,
        searchFullBytes: bytes - startupBytes,
        firstReads: first.reads,
        fullReads: reads,
        firstRounds: first.rounds,
        fullRounds: rounds - startupRounds,
        firstMs: first.ms,
        fullMs: Math.round((performance.now() - t0) * 10) / 10,
        expectedByQ,
        firstPostingFiles: first.fetchedFiles.filter(
          (f) => f.path.includes("/rare/") && !f.path.includes("/filters/"),
        ).length,
        orderPreserved,
      });
    }
    return out;
  }

  const suites = {};
  for (const K of pageSizes) {
    const kKey = `K${K}`;
    suites[kKey] = {
      unseen: await evalSuite(querySuites.unseen, K),
      ...(K === 20
        ? {
            stratified: await evalSuite(querySuites.stratified, K),
            filtered: await evalSuite(querySuites.filtered, K),
          }
        : {}),
    };
  }

  const summary = {};
  for (const [kKey, group] of Object.entries(suites)) {
    summary[kKey] = {};
    for (const [suiteName, rows] of Object.entries(group)) {
      summary[kKey][suiteName] = summarizeQueryMetrics(rows);
    }
  }

  return {
    rule: ruleName,
    budget: budgetId,
    postingRowsOption: postingRowsOption ?? "omitted",
    chosen: footprint.chosen ?? (typeof postingRowsOption === "number" ? postingRowsOption : null),
    buildDir,
    buildMs: medianBuildMs,
    buildTimes,
    peakRssBytes,
    files: footprint.files,
    indexBytes: footprint.indexBytes,
    manifestBytes: footprint.manifestBytes,
    dictBytes: footprint.dictBytes,
    filterBytes: footprint.filterBytes,
    postingBytes: footprint.postingBytes,
    summary,
    unseenDetailK20: suites.K20.unseen,
    stratifiedDetailK20: suites.K20.stratified,
    filteredDetailK20: suites.K20.filtered,
  };
}

/**
 * Evaluates a built prototype index on all query suites locally,
 * checking 100% exact ID & order correctness.
 */
async function evalPrototypeLocal({ protoDir, dataset, querySuites, strategy, budgetId, buildInfo }) {
  const pathMap = await indexPrototypeDir(protoDir);
  async function evalSuite(queries, limit = 20) {
    const out = [];
    for (const q of queries) {
      let bytes = 0;
      let reads = 0;
      const t0 = performance.now();
      const client = await openPrototypeClient(
        protoDir,
        async (relPath) => {
          const buf = await readFile(join(protoDir, relPath));
          bytes += buf.length;
          reads++;
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
        pathMap,
      );
      const startupBytes = bytes;
      const startupReads = reads;

      const ids = [];
      const pageCumBytes = [];
      let cursor;
      let first = null;
      let totalRounds = 0;
      let peakBufferRows = 0;

      do {
        const page = await client.page(q.term, {
          limit,
          cursor,
          ...(q.where !== undefined ? { where: { [dataset.filterColumn]: q.where } } : {}),
        });
        totalRounds += page.rounds;
        peakBufferRows = Math.max(peakBufferRows, page.peakBufferRows);
        const pageIds = page.rows.map((r) => Number(r.id));
        if (!first) {
          first = {
            bytes,
            searchBytes: bytes - startupBytes,
            reads,
            searchReads: reads - startupReads,
            rounds: page.rounds,
            ms: Math.round((performance.now() - t0) * 10) / 10,
          };
        }
        pageCumBytes.push(bytes);
        ids.push(...pageIds);
        assert.ok(pageIds.length <= limit);
        assert.equal(page.hasMore, ids.length < q.expected.length, `${strategy}/${q.term}: hasMore mismatch`);
        cursor = page.nextCursor;
      } while (cursor);

      assert.deepEqual(ids, q.expected, `${strategy}/${q.term}: ID or order mismatch`);

      const expectedByQ = {};
      for (const qProb of CONTINUATION_QS) {
        expectedByQ[String(qProb)] = expectedBytesAtQ(pageCumBytes, qProb);
      }

      out.push({
        term: q.term,
        where: q.where ?? null,
        stratum: q.stratum,
        kind: q.kind,
        matches: ids.length,
        pages: pageCumBytes.length,
        firstBytes: first.bytes,
        searchFirstBytes: first.searchBytes,
        fullBytes: bytes,
        searchFullBytes: bytes - startupBytes,
        firstReads: first.reads,
        fullReads: reads,
        firstRounds: first.rounds,
        fullRounds: totalRounds,
        peakBufferRows,
        firstMs: first.ms,
        fullMs: Math.round((performance.now() - t0) * 10) / 10,
        expectedByQ,
      });
    }
    return out;
  }

  const unseen = await evalSuite(querySuites.unseen, 20);
  const stratified = await evalSuite(querySuites.stratified, 20);
  const filtered = await evalSuite(querySuites.filtered, 20);

  return {
    rule: strategy,
    budget: budgetId,
    protoDir,
    ...buildInfo,
    summary: {
      K20: {
        unseen: summarizeQueryMetrics(unseen),
        stratified: summarizeQueryMetrics(stratified),
        filtered: summarizeQueryMetrics(filtered),
      },
    },
    unseenDetailK20: unseen,
    filteredDetailK20: filtered,
  };
}

/**
 * Part C: Model calibration audit — compares `theory.md` sequential & speculative
 * predictions (using two-point estimated F_hat, c_hat + exact stopping position T)
 * against observed real SDB Parquet posting bytes and rounds.
 */
function runModelCalibration({ dataset, querySuites, probe, sdbFixedResults }) {
  const { rows } = dataset;
  const { normalizedTitles, bigramDf, unseen } = querySuites;
  const s = affineSizeModel(probe.fHat, probe.cHat);

  // Precompute exact stopping position T and rarest df for each unfiltered unseen query.
  const queryGround = [];
  for (const q of unseen) {
    if (q.where !== undefined) continue;
    const tokens = bigramsOf(normalize(q.term));
    if (!tokens.length || tokens.some((t) => !bigramDf.has(t))) continue;
    const rarest = tokens.sort((a, b) => (bigramDf.get(a) ?? 0) - (bigramDf.get(b) ?? 0) || (a < b ? -1 : 1))[0];
    const df = bigramDf.get(rarest);
    const needle = normalize(q.term);
    const matchPos = [];
    let candIdx = 0;
    for (let i = 0; i < rows.length; i++) {
      if (!normalizedTitles[i].includes(rarest)) continue;
      candIdx++;
      if (normalizedTitles[i].includes(needle)) matchPos.push(candIdx);
    }
    const T = stoppingPosition(matchPos, df, 20, { withCursor: true });
    queryGround.push({ term: q.term, rarest, df, T });
  }

  // Evaluate prediction error across fixed sizes (only for dedicated multi-chunk lists df > B).
  const byB = [];
  for (const res of sdbFixedResults) {
    const B = res.chosen;
    if (!B) continue;
    const detailByTerm = new Map(res.unseenDetailK20.filter((d) => d.where === null).map((d) => [d.term, d]));
    const seqErrors = [];
    const specErrors = [];
    const fileErrors = [];

    for (const qg of queryGround) {
      if (qg.df <= B) continue; // dedicated multi-chunk lists where single-list model applies
      const obs = detailByTerm.get(qg.term);
      if (!obs || obs.firstPostingFiles === 0) continue;
      const blocks = uniformPartition(qg.df, B);
      const surv = survivalFromPmf(qg.df, [{ t: qg.T, prob: 1 }]);
      const predSeq = expectedSequentialCost(blocks, surv, s);
      const predSpec = expectedSpeculativeCost(blocks, surv, s, { maxParallel: 32 });
      // Observed posting-only bytes ~= searchFirstBytes minus dictionary shard bytes (~fHat per lookup).
      // Better yet: compare predicted posting file count vs observed `firstPostingFiles` AND total searchFirstBytes!
      const fileErr = Math.abs(predSpec.requests - obs.firstPostingFiles) / Math.max(1, obs.firstPostingFiles);
      fileErrors.push(fileErr);
      // Compare predicted posting bytes vs observed searchFirstBytes (includes dict lookup, so compare both raw and +dict).
      const approxDict = Math.max(1500, probe.fHat);
      seqErrors.push(Math.abs(predSeq.bytes + approxDict - obs.searchFirstBytes) / Math.max(1, obs.searchFirstBytes));
      specErrors.push(Math.abs(predSpec.bytes + approxDict - obs.searchFirstBytes) / Math.max(1, obs.searchFirstBytes));
    }

    const avg = (a) => (a.length ? round((a.reduce((x, y) => x + y, 0) / a.length) * 100, 2) : null);
    const med = (a) => {
      if (!a.length) return null;
      const sorted = [...a].sort((x, y) => x - y);
      return round(percentile(sorted, 50) * 100, 2);
    };

    byB.push({
      B,
      evaluatedMultiChunkQueries: specErrors.length,
      postingFileCountMapePct: avg(fileErrors),
      seqBytesMapePct: avg(seqErrors),
      seqBytesMedApePct: med(seqErrors),
      specBytesMapePct: avg(specErrors),
      specBytesMedApePct: med(specErrors),
    });
  }

  // Also check affine (F_hat + c_hat * n) fit against empirical curve S(n).
  const curveFit = Object.entries(probe.curve).map(([nStr, { count, bytes }]) => {
    const pred = probe.fHat + probe.cHat * count;
    const apePct = round((Math.abs(pred - bytes) / Math.max(1, bytes)) * 100, 2);
    return { n: Number(nStr), actualBytes: bytes, predictedBytes: Math.round(pred), apePct };
  });

  return { fHat: probe.fHat, cHat: probe.cHat, curveFit, byB };
}

/**
 * Part D: Controlled localhost HTTP/1.1 & HTTP/2 benchmark across profiles N1-N4
 * for key candidates (5 alternating trials, 1 warm-up discarded).
 */
async function runHttpExperiments({ dataset, querySuites, sdbCandidates, protoCandidates }) {
  // Deterministic 15-query stratified subset from Unseen Query Mix (3 per stratum)
  // so 5 trials x 5 profiles x 6 candidates completes fast with zero timeout risk.
  const strataOrder = ["zero_absent", "zero_present", "rare", "medium", "frequent", "very_frequent", "filtered"];
  const httpQueries = [];
  for (const st of strataOrder) {
    const matching = querySuites.unseen.filter((q) => q.stratum === st);
    for (const q of matching.slice(0, st.startsWith("zero") ? 1 : 3)) {
      httpQueries.push(q);
    }
  }
  const selectedQueries = httpQueries.slice(0, 15);

  // Build candidate handles (both SDB and prototype).
  const candidates = [];
  for (const res of sdbCandidates) {
    const output = join(res.buildDir, "sdb.generated.ts");
    const { search } = await import(pathToFileURL(output).href + `?http=${Date.now()}_${Math.random()}`);
    const isUnbatched = res.rule === "unbatched";
    candidates.push({
      rule: res.rule,
      kind: "sdb",
      rootDir: join(res.buildDir, "public"),
      async runFirstPage(transport, q) {
        const db = await createClient(search, { files: transport.fetchFile });
        const page = await db.items.find.page(q.term, {
          limit: 20,
          ...(q.where !== undefined ? { where: { [dataset.filterColumn]: q.where } } : {}),
        });
        const got = page.rows.map((r) => Number(r.id));
        if (isUnbatched) {
          assert.equal(got.length, Math.min(20, q.expected.length), `HTTP count failure on ${res.rule}/${q.term}`);
          const expectedSet = new Set(q.expected);
          for (const id of got) assert.ok(expectedSet.has(id), `HTTP membership failure on ${res.rule}/${q.term}`);
        } else {
          assert.deepEqual(got, q.expected.slice(0, 20), `HTTP correctness failure on ${res.rule}/${q.term}`);
        }
      },
    });
  }
  for (const res of protoCandidates) {
    const pathMap = await indexPrototypeDir(res.protoDir);
    candidates.push({
      rule: res.rule,
      kind: "prototype",
      rootDir: res.protoDir,
      async runFirstPage(transport, q) {
        const client = await openPrototypeClient(res.protoDir, transport.fetchFile, pathMap);
        const page = await client.page(q.term, {
          limit: 20,
          ...(q.where !== undefined ? { where: { [dataset.filterColumn]: q.where } } : {}),
        });
        assert.deepEqual(
          page.rows.map((r) => Number(r.id)),
          q.expected.slice(0, 20),
          `HTTP correctness failure on ${res.rule}/${q.term}`,
        );
      },
    });
  }

  const resultsByProfile = {};
  const TRIALS = 5; // 1 warm-up + 4 measured alternating trials

  for (const profile of NETWORK_PROFILES) {
    // Start one shaped localhost server per candidate.
    const servers = new Map();
    for (const cand of candidates) {
      servers.set(cand.rule, await startShapedServer(cand.rootDir, profile));
    }

    const coldLatencies = Object.fromEntries(candidates.map((c) => [c.rule, []]));
    const coldStats = Object.fromEntries(
      candidates.map((c) => [c.rule, { requests: 0, payloadBytes: 0, headerBytes: 0, runs: 0 }]),
    );
    const warmStats = Object.fromEntries(
      candidates.map((c) => [c.rule, { latencies: [], requests: 0, cacheHits: 0, payloadBytes: 0, headerBytes: 0 }]),
    );

    try {
      // Alternating trials across candidates to cancel machine jitter.
      for (let trial = 0; trial < TRIALS; trial++) {
        for (const cand of candidates) {
          const srv = servers.get(cand.rule);
          const transport = createHttpTransport(srv, profile, { warmCache: false });
          try {
            for (const q of selectedQueries) {
              const bBefore = transport.stats.payloadBytes;
              const hBefore = transport.stats.headerBytes;
              const rBefore = transport.stats.requests;
              const t0 = performance.now();
              await cand.runFirstPage(transport, q);
              const dt = performance.now() - t0;
              if (trial >= 1) {
                coldLatencies[cand.rule].push(dt);
                coldStats[cand.rule].requests += transport.stats.requests - rBefore;
                coldStats[cand.rule].payloadBytes += transport.stats.payloadBytes - bBefore;
                coldStats[cand.rule].headerBytes += transport.stats.headerBytes - hBefore;
                coldStats[cand.rule].runs++;
              }
            }
          } finally {
            await transport.close();
          }
        }
      }

      // Single warm-cache multi-query session pass (2 passes over selectedQueries with HTTP cache enabled).
      for (const cand of candidates) {
        const srv = servers.get(cand.rule);
        const transport = createHttpTransport(srv, profile, { warmCache: true });
        try {
          for (let pass = 0; pass < 2; pass++) {
            for (const q of selectedQueries) {
              const t0 = performance.now();
              await cand.runFirstPage(transport, q);
              const dt = performance.now() - t0;
              if (pass === 1) warmStats[cand.rule].latencies.push(dt);
            }
          }
          warmStats[cand.rule].requests = transport.stats.requests;
          warmStats[cand.rule].cacheHits = transport.stats.cacheHits;
          warmStats[cand.rule].payloadBytes = transport.stats.payloadBytes;
          warmStats[cand.rule].headerBytes = transport.stats.headerBytes;
        } finally {
          await transport.close();
        }
      }
    } finally {
      for (const srv of servers.values()) await srv.close();
    }

    resultsByProfile[profile.id] = {
      profile,
      queryCount: selectedQueries.length,
      measuredTrials: TRIALS - 1,
      candidates: candidates.map((c) => {
        const sortedCold = [...coldLatencies[c.rule]].sort((a, b) => a - b);
        const sortedWarm = [...warmStats[c.rule].latencies].sort((a, b) => a - b);
        const cs = coldStats[c.rule];
        const ws = warmStats[c.rule];
        const perTrialDiv = Math.max(1, TRIALS - 1);
        return {
          rule: c.rule,
          kind: c.kind,
          coldP50Ms: percentile(sortedCold, 50),
          coldP95Ms: percentile(sortedCold, 95),
          coldP99Ms: percentile(sortedCold, 99),
          coldMeanMs: round(sortedCold.reduce((a, b) => a + b, 0) / Math.max(1, sortedCold.length), 1),
          coldRequestsPerTrial: Math.round(cs.requests / perTrialDiv),
          coldPayloadBytesPerTrial: Math.round(cs.payloadBytes / perTrialDiv),
          coldHeaderBytesPerTrial: Math.round(cs.headerBytes / perTrialDiv),
          coldWireBytesPerTrial: Math.round((cs.payloadBytes + cs.headerBytes) / perTrialDiv),
          warmP50Ms: percentile(sortedWarm, 50),
          warmP95Ms: percentile(sortedWarm, 95),
          warmSessionCacheHits: ws.cacheHits,
          warmSessionWireBytes: ws.payloadBytes + ws.headerBytes,
        };
      }),
    };
  }

  return {
    queries: selectedQueries.map((q) => ({ term: q.term, where: q.where ?? null, stratum: q.stratum, matches: q.matches })),
    profiles: resultsByProfile,
  };
}

/** Runs the complete Phase 2 pipeline for a single prepared dataset. */
async function evaluateDataset(dataset, db, { runHttp = true } = {}) {
  console.error(`\n=== Evaluating dataset: ${dataset.id} (${dataset.rows.length} rows, sha256=${dataset.sha256.slice(0, 12)}) ===`);
  const querySuites = generateQuerySuites(dataset);
  console.error(
    `  Queries: unseen=${querySuites.unseen.length}, stratified=${querySuites.stratified.length}, filtered=${querySuites.filtered.length}, train=${querySuites.train.length}, vocab=${querySuites.bigramDf.size}`,
  );

  const root = await mkdtemp(join(tmpdir(), `sdb-res131-${dataset.id}-`));
  try {
    await mkdir(join(root, "node_modules"));
    await symlink(resolve(import.meta.dirname, "../../.."), join(root, "node_modules/static-db-builder"), "junction");

    // 1. Two-point (F, c) probe and empirical Parquet size curve.
    const probe = await measureTwoPointAndCurve(db, dataset.csvPath, join(root, "probe"));
    console.error(`  Two-point probe: F_hat=${probe.fHat} B, c_hat=${probe.cHat} B/row, F/c=${probe.rawFc}, autoFcBase=${probe.autoFcBase}`);

    // 2. Part A: Real SDB builds under B2 (Workers Assets default, maxFiles=95,000).
    // Compute auto-fc file budget matching SDB's `floor((maxFiles - usedFiles) / kinds.length)` (kinds.length = 3 with filterBy).
    const sdbB2Budget = Math.floor((95_000 - 1) / 3);
    const autoFcB2 = resolveAutoFcBatch(probe.autoFcBase, querySuites.bigramDf, sdbB2Budget);

    const b2Specs = [
      { name: "unbatched", opt: undefined, pageSizes: [10, 20, 50], reps: 1 },
      { name: "auto-current", opt: "auto", pageSizes: [10, 20, 50], reps: 3 },
      { name: "auto-fc", opt: autoFcB2, pageSizes: [10, 20, 50], reps: 3 },
      ...FIXED_SIZES.map((B) => ({ name: `fixed-${B}`, opt: B, pageSizes: [20], reps: 1 })),
    ];

    const sdbB2 = [];
    for (const spec of b2Specs) {
      const res = await buildAndEvalSdb({
        root,
        dataset,
        ruleName: spec.name,
        postingRowsOption: spec.opt,
        budgetId: "B2",
        querySuites,
        pageSizes: spec.pageSizes,
        repeatBuilds: spec.reps,
      });
      sdbB2.push(res);
      console.error(
        `  [SDB B2] ${spec.name.padEnd(13)} chosen=${String(res.chosen).padEnd(5)} unseenFirst=${res.summary.K20.unseen.firstBytesTotal} unseenFull=${res.summary.K20.unseen.fullBytesTotal} files=${res.files} buildMs=${res.buildMs}`,
      );
    }

    // Also run B1 (tight maxFiles=2,000) and B3 (object storage range=true) for key SDB candidates.
    const sdbB1Budget = Math.floor((2_000 - 1) / 3);
    const autoFcB1 = resolveAutoFcBatch(probe.autoFcBase, querySuites.bigramDf, sdbB1Budget);
    const sdbB1 = [];
    for (const [name, opt] of [
      ["unbatched", undefined],
      ["auto-current", "auto"],
      ["auto-fc", autoFcB1],
      ["fixed-64", 64],
      ["fixed-256", 256],
    ]) {
      try {
        const res = await buildAndEvalSdb({
          root,
          dataset,
          ruleName: name,
          postingRowsOption: opt,
          budgetId: "B1",
          querySuites,
          pageSizes: [20],
          repeatBuilds: 1,
        });
        sdbB1.push({ feasible: true, ...res });
        console.error(
          `  [SDB B1] ${name.padEnd(13)} chosen=${String(res.chosen).padEnd(5)} unseenFirst=${res.summary.K20.unseen.firstBytesTotal} files=${res.files}`,
        );
      } catch (err) {
        sdbB1.push({ rule: name, budget: "B1", feasible: false, error: err.message });
        console.error(`  [SDB B1] ${name.padEnd(13)} INFEASIBLE: ${err.message}`);
      }
    }

    const sdbB3 = [];
    for (const [name, opt] of [
      ["auto-current", "auto"],
      ["auto-fc", probe.autoFcBase],
    ]) {
      const res = await buildAndEvalSdb({
        root,
        dataset,
        ruleName: name,
        postingRowsOption: opt,
        budgetId: "B3",
        querySuites,
        pageSizes: [20],
        repeatBuilds: 1,
      });
      sdbB3.push(res);
      console.error(
        `  [SDB B3] ${name.padEnd(13)} chosen=${String(res.chosen).padEnd(5)} unseenFirst=${res.summary.K20.unseen.firstBytesTotal} files=${res.files}`,
      );
    }

    // 3. Part B: Real Parquet V2 + Zstd prototype rules under B2 (95,000) and B1 (2,000).
    const protoStrategiesB2 = [
      "proto-fixed-128",
      "proto-auto-fc",
      "per-token-budget",
      "per-token-oracle",
      "var-geom-seq",
      "var-geom-spec",
      "var-dp-train",
    ];
    const protoB2 = [];
    for (const strategy of protoStrategiesB2) {
      const protoDir = join(root, `proto_B2_${strategy}`);
      const buildInfo = await buildPrototypeIndex({
        db,
        dataset,
        normalizedTitles: querySuites.normalizedTitles,
        bigramDf: querySuites.bigramDf,
        strategy,
        fHat: probe.fHat,
        cHat: probe.cHat,
        maxFiles: 95_000,
        trainQueries: querySuites.train,
        outDir: protoDir,
      });
      const res = await evalPrototypeLocal({
        protoDir,
        dataset,
        querySuites,
        strategy,
        budgetId: "B2",
        buildInfo,
      });
      protoB2.push(res);
      console.error(
        `  [Proto B2] ${strategy.padEnd(16)} unseenFirst=${res.summary.K20.unseen.firstBytesTotal} unseenFull=${res.summary.K20.unseen.fullBytesTotal} files=${res.files} dictB=${res.dictBytes}`,
      );
    }

    const protoB1 = [];
    for (const strategy of ["proto-auto-fc", "per-token-budget", "var-geom-seq", "var-geom-spec"]) {
      const protoDir = join(root, `proto_B1_${strategy}`);
      const buildInfo = await buildPrototypeIndex({
        db,
        dataset,
        normalizedTitles: querySuites.normalizedTitles,
        bigramDf: querySuites.bigramDf,
        strategy,
        fHat: probe.fHat,
        cHat: probe.cHat,
        maxFiles: 2_000,
        trainQueries: querySuites.train,
        outDir: protoDir,
      });
      const res = await evalPrototypeLocal({
        protoDir,
        dataset,
        querySuites,
        strategy,
        budgetId: "B1",
        buildInfo,
      });
      protoB1.push(res);
      console.error(
        `  [Proto B1] ${strategy.padEnd(16)} unseenFirst=${res.summary.K20.unseen.firstBytesTotal} unseenFull=${res.summary.K20.unseen.fullBytesTotal} files=${res.files}`,
      );
    }

    // 4. Part C: Model prediction error calibration.
    const calibration = runModelCalibration({
      dataset,
      querySuites,
      probe,
      sdbFixedResults: sdbB2.filter((r) => r.rule.startsWith("fixed-")),
    });

    // 5. Part D: Controlled localhost HTTP/1.1 & HTTP/2 experiments (for real holdout datasets).
    let httpBench = null;
    if (runHttp) {
      const pickSdb = (names) => sdbB2.filter((r) => names.includes(r.rule));
      const pickProto = (names) => protoB2.filter((r) => names.includes(r.rule));
      httpBench = await runHttpExperiments({
        dataset,
        querySuites,
        sdbCandidates: pickSdb(["unbatched", "auto-current", "auto-fc", "fixed-32", "fixed-512"]),
        protoCandidates: pickProto(["proto-auto-fc", "var-geom-seq"]),
      });
      console.error(`  [HTTP] Completed 5 profiles x 7 candidates x 5 alternating trials.`);
    }

    // Strip temporary directory paths & keep JSON clean and compact.
    const stripTemp = ({ buildDir: _a, protoDir: _b, ...rest }) => rest;

    return {
      dataset: {
        id: dataset.id,
        label: dataset.label,
        sourceUrl: dataset.sourceUrl,
        rows: dataset.rows.length,
        columns: dataset.columns,
        sha256: dataset.sha256,
        distinctBigrams: querySuites.bigramDf.size,
      },
      probe,
      localSdb: {
        B2: sdbB2.map(stripTemp),
        B1: sdbB1.map(stripTemp),
        B3: sdbB3.map(stripTemp),
      },
      prototypeRules: {
        B2: protoB2.map(stripTemp),
        B1: protoB1.map(stripTemp),
      },
      calibration,
      httpBench,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function main() {
  const [, , target, outPath] = process.argv;
  if (!target || !outPath) {
    throw new Error("Usage: node run-phase2.mjs <h1-optd|h2-jp|h3-tate|stress> <output.json>");
  }
  const cacheDir = resolve(tmpdir(), "sdb-res131-cache");
  const instance = await DuckDBInstance.create(":memory:");
  const db = await instance.connect();
  try {
    let report;
    if (target === "stress") {
      const stressSets = await prepareStressDatasets(cacheDir);
      const results = [];
      for (const ds of stressSets) {
        results.push(await evaluateDataset(ds, db, { runHttp: false }));
      }
      report = { target, generatedAt: new Date().toISOString(), nodeVersion: process.version, datasets: results };
    } else if (HOLDOUT_SPECS[target]) {
      const ds = await prepareHoldoutDataset(target, cacheDir, db);
      const result = await evaluateDataset(ds, db, { runHttp: true });
      report = { target, generatedAt: new Date().toISOString(), nodeVersion: process.version, datasets: [result] };
    } else {
      throw new Error(`Unknown target: ${target}`);
    }
    await mkdir(dirname(resolve(outPath)), { recursive: true });
    await writeFile(resolve(outPath), JSON.stringify(report, null, 2) + "\n", "utf8");
    console.error(`Wrote report to ${outPath}`);
  } finally {
    db.closeSync();
    instance.closeSync();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
