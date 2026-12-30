/**
 * Real Parquet V2 + Zstd prototype index builder and reader for evaluating
 * partitioning strategies not yet implemented in `src/`:
 * - Two-point (F, c) estimator (`auto-fc`) + empirical size curve calibration
 * - Per-token uniform batch sizing (`per-token-budget`, `per-token-oracle`)
 * - Geometric variable boundaries (`var-geom-seq`, `var-geom-spec`)
 * - Training-split additive DP variable boundaries (`var-dp-train`)
 * - Parity control (`proto-fixed-128`) cross-checked against real SDB
 *
 * Uses the exact same DuckDB Parquet V2 + Zstd writer and `hyparquet` + `fzstd`/`node:zlib`
 * reader stack as SDB, and accounts honestly for all dictionary, filter-directory,
 * manifest, shared hash-bucket, and dedicated posting file bytes.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parquetReadObjects } from "hyparquet";
import { decompress as fzstdDecompress } from "fzstd";
import {
  affineSizeModel,
  dpOptimalAdditive,
  geometricPartition,
  stoppingPosition,
  survivalFromPmf,
} from "../model.mjs";
import { bigramsOf, normalize } from "./datasets.mjs";

const zstdNative = process.getBuiltinModule?.("node:zlib")?.zstdDecompressSync;
const compressors = {
  ZSTD: (data) => {
    if (zstdNative) {
      const out = zstdNative(data);
      return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
    }
    return fzstdDecompress(data);
  },
};

function hashBucket(key, buckets) {
  if (buckets <= 1) return 0;
  const h = createHash("sha256").update(key).digest();
  return h.readUInt32BE(0) % buckets;
}

function nearestPow2(x, min = 32, max = 2048) {
  const clamped = Math.max(min, Math.min(max, x));
  const lo = 2 ** Math.floor(Math.log2(clamped));
  const hi = 2 ** Math.ceil(Math.log2(clamped));
  return clamped / lo < hi / clamped ? lo : hi;
}

function quoteSql(s) {
  return "'" + String(s).replaceAll("'", "''") + "'";
}

/**
 * Estimates fixed Parquet V2 + Zstd overhead F and marginal compressed bytes/row c
 * via two-point sampling at n1 = 32 and n2 = 256, plus measures the empirical size
 * curve at n in [16, 32, 64, 128, 256, 512, 1024] for model calibration (MAPE).
 */
export async function measureTwoPointAndCurve(db, csvPath, tempDir) {
  await mkdir(tempDir, { recursive: true });
  const p = quoteSql(csvPath);
  await db.run(`CREATE OR REPLACE TEMP TABLE __probe_src AS
    SELECT *, row_number() OVER (ORDER BY id::INTEGER) AS seq
    FROM read_csv(${p}, header=true, all_varchar=true)`);

  const curve = {};
  for (const n of [16, 32, 64, 128, 256, 512, 1024]) {
    const outFile = join(tempDir, `sample_${n}.parquet`);
    const res = await db.runAndReadAll(`COPY (
      SELECT '0:ab' AS g, (row_number() OVER (ORDER BY seq) - 1)::INTEGER AS sdb_rank, * EXCLUDE (seq)
      FROM (SELECT * FROM __probe_src ORDER BY hash(seq), seq LIMIT ${n})
      ORDER BY sdb_rank
    ) TO ${quoteSql(outFile)} (FORMAT parquet, PARQUET_VERSION v2, COMPRESSION zstd, COMPRESSION_LEVEL 3, RETURN_STATS)`);
    const row = res.getRowObjects()[0];
    curve[n] = {
      count: Number(row.count),
      bytes: Number(row.file_size_bytes),
    };
  }

  const n1 = curve[32].count;
  const s1 = curve[32].bytes;
  const n2 = curve[256].count;
  const s2 = curve[256].bytes;

  const cHat = n2 > n1 ? Math.max(1, (s2 - s1) / (n2 - n1)) : s2 / Math.max(1, n2);
  const fHat = Math.max(0, s1 - cHat * n1);
  const rawFc = fHat / cHat;
  const autoFcBase = nearestPow2(rawFc, 32, 2048);

  return {
    fHat: Math.round(fHat * 10) / 10,
    cHat: Math.round(cHat * 100) / 100,
    rawFc: Math.round(rawFc * 10) / 10,
    autoFcBase,
    curve,
  };
}

/**
 * Computes the final index-wide `auto-fc` batch size respecting the exact same
 * file-budget doubling rule as SDB's `prepareTerms` (`src/plugins/engine/parquet/inverted-build.ts`).
 */
export function resolveAutoFcBatch(autoFcBase, bigramDf, fileBudget) {
  let batch = autoFcBase;
  const dfs = [...bigramDf.values()];
  while (batch < 2 ** 30) {
    let demand = 0;
    for (const df of dfs) {
      if (df > batch) demand += 1 + Math.floor((df - 1) / batch);
    }
    if (demand <= fileBudget) break;
    batch *= 2;
  }
  return batch;
}

/**
 * Computes per-term block boundaries `[b_1, b_2, ...]` for each prototype strategy.
 *
 * Returns a Map<term, { blockSizes: number[], mode: string, extraMetaBytes: number }>.
 */
export function planTermPartitions({
  strategy,
  bigramDf,
  fHat,
  cHat,
  fileBudget,
  trainQueries,
  normalizedTitles,
  rows,
}) {
  const b0 = nearestPow2(fHat / cHat, 32, 2048);
  const plan = new Map();

  // Sort terms by df descending for deterministic allocation.
  const terms = [...bigramDf.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));

  if (strategy === "proto-fixed-128" || strategy === "proto-auto-fc") {
    const fixedB = strategy === "proto-fixed-128" ? 128 : resolveAutoFcBatch(b0, bigramDf, fileBudget);
    let remaining = fileBudget;
    for (const [term, df] of terms) {
      if (df <= fixedB) continue;
      const chunks = Math.ceil(df / fixedB);
      if (chunks > remaining) continue;
      remaining -= chunks;
      const sizes = [];
      for (let rem = df; rem > 0; rem -= fixedB) sizes.push(Math.min(fixedB, rem));
      plan.set(term, { blockSizes: sizes, dedicated: true, batchRows: fixedB });
    }
    return { plan, b0: fixedB, strategy };
  }

  if (strategy === "var-geom-seq" || strategy === "var-geom-spec") {
    let remaining = fileBudget;
    for (const [term, df] of terms) {
      if (df <= b0) continue;
      const sizes = geometricPartition(df, b0, 2);
      if (sizes.length > remaining) continue;
      remaining -= sizes.length;
      plan.set(term, { blockSizes: sizes, dedicated: true, firstBlock: b0 });
    }
    return { plan, b0, strategy };
  }

  if (strategy === "per-token-budget" || strategy === "per-token-oracle") {
    // Estimate per-term query weight w_t and typical stopping position T_t.
    const termWeights = new Map();
    const termStops = new Map();
    if (strategy === "per-token-oracle" && trainQueries?.length) {
      for (const q of trainQueries) {
        const bgs = bigramsOf(normalize(q.term));
        if (!bgs.length || bgs.some((bg) => !bigramDf.has(bg))) continue;
        const rarest = bgs.sort((a, b) => (bigramDf.get(a) ?? 0) - (bigramDf.get(b) ?? 0) || (a < b ? -1 : 1))[0];
        termWeights.set(rarest, (termWeights.get(rarest) ?? 0) + 1);
        // Compute candidate stopping position T in the rarest bigram's list.
        const postMatches = [];
        let candIdx = 0;
        const needle = normalize(q.term);
        for (let i = 0; i < rows.length; i++) {
          if (!normalizedTitles[i].includes(rarest)) continue;
          candIdx++;
          if (q.where !== undefined && rows[i].category !== q.where) continue;
          if (normalizedTitles[i].includes(needle)) postMatches.push(candIdx);
        }
        const tPos = stoppingPosition(postMatches, candIdx, 20, { withCursor: true });
        const arr = termStops.get(rarest) ?? [];
        arr.push(tPos);
        termStops.set(rarest, arr);
      }
    }

    // Candidate power-of-two batch sizes per term; allocate file slots greedily by marginal cost savings / file.
    const candidateSizes = [32, 64, 128, 256, 512, 1024, 2048, 4096];
    const s = affineSizeModel(fHat, cHat);
    const termFrontiers = [];

    for (const [term, df] of terms) {
      if (df <= 32) continue;
      const w = strategy === "per-token-oracle" ? (termWeights.get(term) ?? 0.05) : 1.0;
      const stops = termStops.get(term);
      // Workload-free prior for per-token-budget: mixture of early hit (T = min(df, 4*21)) and full scan (T = df).
      const pmf = stops?.length
        ? stops.map((t) => ({ t, prob: 1 / stops.length }))
        : [
            { t: Math.min(df, 64), prob: 0.5 },
            { t: Math.min(df, 256), prob: 0.25 },
            { t: df, prob: 0.25 },
          ];
      const surv = survivalFromPmf(df, pmf);

      const options = [{ files: 0, batchRows: df, cost: w * (s(1, df) + 4096) }]; // shared fallback baseline
      for (const B of candidateSizes) {
        if (B >= df) {
          options.push({ files: 1, batchRows: df, cost: w * s(1, df) });
          continue;
        }
        const chunks = Math.ceil(df / B);
        let expBytes = 0;
        for (let a = 1; a <= df; a += B) {
          const e = Math.min(df, a + B - 1);
          expBytes += s(a, e) * surv[a];
        }
        options.push({ files: chunks, batchRows: B, cost: w * expBytes });
      }
      // Keep lower Pareto envelope ordered by increasing files.
      options.sort((a, b) => a.files - b.files || a.cost - b.cost);
      const pareto = [];
      for (const opt of options) {
        if (!pareto.length || opt.cost < pareto.at(-1).cost - 1e-6) {
          pareto.push(opt);
        }
      }
      termFrontiers.push({ term, df, pareto, curIdx: 0 });
    }

    // Greedy marginal-benefit-per-file allocation within `fileBudget`.
    let usedFiles = 0;
    for (;;) {
      let bestTerm = null;
      let bestNextIdx = -1;
      let bestGainPerFile = 0;
      for (const entry of termFrontiers) {
        const cur = entry.pareto[entry.curIdx];
        for (let j = entry.curIdx + 1; j < entry.pareto.length; j++) {
          const nxt = entry.pareto[j];
          const dfFiles = nxt.files - cur.files;
          if (dfFiles <= 0 || usedFiles + dfFiles > fileBudget) continue;
          const gainPerFile = (cur.cost - nxt.cost) / dfFiles;
          if (gainPerFile > bestGainPerFile) {
            bestGainPerFile = gainPerFile;
            bestTerm = entry;
            bestNextIdx = j;
          }
        }
      }
      if (!bestTerm) break;
      usedFiles += bestTerm.pareto[bestNextIdx].files - bestTerm.pareto[bestTerm.curIdx].files;
      bestTerm.curIdx = bestNextIdx;
    }

    for (const entry of termFrontiers) {
      const chosen = entry.pareto[entry.curIdx];
      if (chosen.files === 0 || chosen.batchRows >= entry.df) continue;
      const B = chosen.batchRows;
      const sizes = [];
      for (let rem = entry.df; rem > 0; rem -= B) sizes.push(Math.min(B, rem));
      plan.set(entry.term, { blockSizes: sizes, dedicated: true, batchRows: B });
    }
    return { plan, b0, strategy };
  }

  if (strategy === "var-dp-train") {
    // Training-split additive DP over coarse 16-row grid (keeps DP O((N/16)^2) super fast!).
    const s = affineSizeModel(fHat, cHat);
    const termStops = new Map();
    for (const q of trainQueries ?? []) {
      const bgs = bigramsOf(normalize(q.term));
      if (!bgs.length || bgs.some((bg) => !bigramDf.has(bg))) continue;
      const rarest = bgs.sort((a, b) => (bigramDf.get(a) ?? 0) - (bigramDf.get(b) ?? 0) || (a < b ? -1 : 1))[0];
      const postMatches = [];
      let candIdx = 0;
      const needle = normalize(q.term);
      for (let i = 0; i < rows.length; i++) {
        if (!normalizedTitles[i].includes(rarest)) continue;
        candIdx++;
        if (q.where !== undefined && rows[i].category !== q.where) continue;
        if (normalizedTitles[i].includes(needle)) postMatches.push(candIdx);
      }
      const tPos = stoppingPosition(postMatches, candIdx, 20, { withCursor: true });
      const arr = termStops.get(rarest) ?? [];
      arr.push(tPos);
      termStops.set(rarest, arr);
    }

    let remaining = fileBudget;
    for (const [term, df] of terms) {
      if (df <= b0) continue;
      const stops = termStops.get(term);
      let sizes;
      if (stops?.length) {
        // Discretize into super-units of step = max(16, ceil(df / 120)) rows so DP is instant.
        const step = Math.max(16, Math.ceil(df / 120));
        const units = Math.ceil(df / step);
        const unitPmfMap = new Map();
        for (const t of stops) {
          const u = Math.min(units, Math.ceil(t / step));
          unitPmfMap.set(u, (unitPmfMap.get(u) ?? 0) + 1 / stops.length);
        }
        // Small regularization (10% full scan) so unseen queries don't completely collapse.
        const pmf = [];
        let sum = 0;
        for (const [u, prob] of unitPmfMap) {
          const p = prob * 0.9;
          pmf.push({ t: u, prob: p });
          sum += p;
        }
        pmf.push({ t: units, prob: Math.max(0, 1 - sum) });
        const surv = survivalFromPmf(units, pmf);
        const unitRows = (a, e) => Math.min(df, e * step) - (a - 1) * step;
        const dp = dpOptimalAdditive(units, (a, e) => s(1, unitRows(a, e)) * surv[a]);
        sizes = [];
        let pos = 0;
        for (const uLen of dp.blockSizes) {
          const take = Math.min(df - pos, uLen * step);
          if (take > 0) sizes.push(take);
          pos += take;
        }
      } else {
        // Unseen terms fall back to geometric partition.
        sizes = geometricPartition(df, b0, 2);
      }
      if (sizes.length <= 1 || sizes.length > remaining) continue;
      remaining -= sizes.length;
      plan.set(term, { blockSizes: sizes, dedicated: true, cuts: sizes });
    }
    return { plan, b0, strategy };
  }

  throw new Error(`Unknown prototype strategy: ${strategy}`);
}

/**
 * Builds a complete real Parquet V2 + Zstd prototype index on disk for any strategy
 * (dedicated consecutive posting files + shared hash buckets + paged dictionary + `.filters` directory + manifest.json).
 */
export async function buildPrototypeIndex({
  db,
  dataset,
  normalizedTitles,
  bigramDf,
  strategy,
  fHat,
  cHat,
  maxFiles,
  trainQueries,
  outDir,
}) {
  const buildStart = performance.now();
  await mkdir(join(outDir, "terms"), { recursive: true });
  await mkdir(join(outDir, "postings"), { recursive: true });
  await mkdir(join(outDir, "filters"), { recursive: true });

  const { rows, filterColumn } = dataset;
  // Reserve shared buckets + dictionary buckets + filter buckets + manifest.
  const dictBuckets = Math.min(64, Math.max(1, 2 ** Math.ceil(Math.log2(Math.max(1, bigramDf.size / 512)))));
  const filterBuckets = filterColumn ? Math.min(64, Math.max(1, dictBuckets)) : 0;
  const sharedBuckets = Math.min(
    Math.max(1, Math.floor((maxFiles - dictBuckets - filterBuckets - 2) / 4)),
    Math.max(8, 2 ** Math.ceil(Math.log2(Math.max(1, (rows.length * 10 * cHat) / 16384)))),
  );
  const dedicatedBudget = Math.max(0, maxFiles - dictBuckets - filterBuckets - sharedBuckets - 1);

  const { plan, b0 } = planTermPartitions({
    strategy,
    bigramDf,
    fHat,
    cHat,
    fileBudget: dedicatedBudget,
    trainQueries,
    normalizedTitles,
    rows,
  });

  // Assign consecutive dedicated file IDs starting at `sharedBuckets`.
  let nextDedicated = sharedBuckets;
  const dictEntries = [];
  const termChunkMap = new Map(); // term -> { firstFile, blockSizes, cumStarts }
  for (const [term, df] of [...bigramDf.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const entry = plan.get(term);
    if (entry && entry.dedicated && entry.blockSizes.length > 1) {
      const firstFile = nextDedicated;
      nextDedicated += entry.blockSizes.length;
      const cumStarts = [];
      let acc = 0;
      for (const sz of entry.blockSizes) {
        cumStarts.push(acc);
        acc += sz;
      }
      termChunkMap.set(term, { firstFile, blockSizes: entry.blockSizes, cumStarts });
      const dictRow = { g: term, df, first_file: firstFile };
      if (strategy === "per-token-budget" || strategy === "per-token-oracle") {
        dictRow.batch_rows = entry.batchRows;
      } else if (strategy === "var-dp-train") {
        dictRow.cuts = entry.blockSizes.join(",");
      }
      dictEntries.push(dictRow);
    } else {
      const dictRow = { g: term, df, first_file: null };
      if (strategy === "per-token-budget" || strategy === "per-token-oracle") {
        dictRow.batch_rows = null;
      } else if (strategy === "var-dp-train") {
        dictRow.cuts = null;
      }
      dictEntries.push(dictRow);
    }
  }

  // Group postings into physical file numbers (shared buckets 0..sharedBuckets-1, dedicated >= sharedBuckets)
  // and build `.filters` map for multi-chunk terms.
  const filePostings = new Map(); // fileNo -> array of { g, sdb_rank, row }
  const filterMap = new Map(); // "term:cat" -> Set(chunkIdx)

  const termSeenCount = new Map();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const bgs = bigramsOf(normalizedTitles[i]);
    for (const term of bgs) {
      const idx = termSeenCount.get(term) ?? 0;
      termSeenCount.set(term, idx + 1);
      const info = termChunkMap.get(term);
      let fileNo;
      let chunkIdx;
      let rank;
      if (info) {
        // Binary search chunk index in cumStarts.
        let lo = 0;
        let hi = info.cumStarts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (info.cumStarts[mid] <= idx) lo = mid;
          else hi = mid - 1;
        }
        chunkIdx = lo;
        rank = idx - info.cumStarts[chunkIdx];
        fileNo = info.firstFile + chunkIdx;
        if (filterColumn && row[filterColumn] != null) {
          const fk = term + ":" + row[filterColumn];
          let set = filterMap.get(fk);
          if (!set) {
            set = new Set();
            filterMap.set(fk, set);
          }
          set.add(chunkIdx);
        }
      } else {
        chunkIdx = 0;
        rank = idx;
        fileNo = hashBucket("0:" + term, sharedBuckets);
      }
      const key = `${chunkIdx}:${term}`;
      let arr = filePostings.get(fileNo);
      if (!arr) {
        arr = [];
        filePostings.set(fileNo, arr);
      }
      arr.push({ g: key, sdb_rank: rank, rowId: row.id });
    }
  }

  // Write posting files via DuckDB COPY PARTITION_BY in batches (fast, exact Parquet V2 + Zstd level 3!).
  const srcCsv = quoteSql(dataset.csvPath);
  await db.run(`CREATE OR REPLACE TEMP TABLE __proto_rows AS SELECT * FROM read_csv(${srcCsv}, header=true, all_varchar=true)`);

  // Stage posting assignment table in lossless NDJSON -> DuckDB temp table for fast bulk Parquet writing.
  const assignPath = join(outDir, "__assign.ndjson");
  const assignLines = [];
  for (const [fileNo, list] of filePostings) {
    for (const item of list) {
      assignLines.push(JSON.stringify({ file_no: fileNo, g: item.g, sdb_rank: item.sdb_rank, id: String(item.rowId) }));
    }
  }
  await writeFile(assignPath, assignLines.join("\n") + "\n", "utf8");
  await db.run(`CREATE OR REPLACE TEMP TABLE __proto_assign AS
    SELECT file_no::INTEGER AS file_no, g::VARCHAR AS g, sdb_rank::INTEGER AS sdb_rank, id::VARCHAR AS id
    FROM read_json_auto(${quoteSql(assignPath)})`);

  // Pre-materialize joined postings once in sorted order, then write in 1,000-file batches.
  await db.run(`CREATE OR REPLACE TEMP TABLE __proto_joined AS
    SELECT a.file_no, a.g, a.sdb_rank, r.*
    FROM __proto_assign a
    JOIN __proto_rows r ON r.id = a.id
    ORDER BY a.file_no, a.g, a.sdb_rank`);
  const maxFileNo = nextDedicated - 1;
  const step = 1000;
  for (let lo = 0; lo <= maxFileNo; lo += step) {
    const hi = lo + step - 1;
    await db.run(`COPY (
      SELECT * FROM __proto_joined WHERE file_no BETWEEN ${lo} AND ${hi}
    ) TO ${quoteSql(join(outDir, "postings"))}
      (FORMAT parquet, PARQUET_VERSION v2, COMPRESSION zstd, COMPRESSION_LEVEL 3, PARTITION_BY (file_no), OVERWRITE_OR_IGNORE)`);
  }
  await db.run(`DROP TABLE IF EXISTS __proto_joined`);

  // Write dictionary Parquet files (hash-bucketed).
  const dictAssignPath = join(outDir, "__dict.json");
  const dictWithBucket = dictEntries.map((d) => ({ bucket: hashBucket(d.g, dictBuckets), ...d }));
  await writeFile(dictAssignPath, dictWithBucket.map((d) => JSON.stringify(d)).join("\n") + "\n", "utf8");
  await db.run(`COPY (
    SELECT * FROM read_json_auto(${quoteSql(dictAssignPath)}) ORDER BY bucket, g
  ) TO ${quoteSql(join(outDir, "terms"))}
    (FORMAT parquet, PARQUET_VERSION v2, COMPRESSION zstd, COMPRESSION_LEVEL 3, PARTITION_BY (bucket), OVERWRITE_OR_IGNORE)`);

  // Write `.filters` Parquet files if applicable.
  if (filterColumn && filterMap.size > 0) {
    const filtAssignPath = join(outDir, "__filters.json");
    const filtRows = [];
    for (const [fk, set] of filterMap) {
      filtRows.push({ bucket: hashBucket(fk, filterBuckets), g: fk, chunks: [...set].sort((a, b) => a - b) });
    }
    await writeFile(filtAssignPath, filtRows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
    await db.run(`COPY (
      SELECT * FROM read_json_auto(${quoteSql(filtAssignPath)}) ORDER BY bucket, g
    ) TO ${quoteSql(join(outDir, "filters"))}
      (FORMAT parquet, PARQUET_VERSION v2, COMPRESSION zstd, COMPRESSION_LEVEL 3, PARTITION_BY (bucket), OVERWRITE_OR_IGNORE)`);
  }

  // Clean up temp staging files so only real index files remain in outDir.
  const { rm } = await import("node:fs/promises");
  await Promise.all([
    rm(assignPath, { force: true }),
    rm(dictAssignPath, { force: true }),
    rm(join(outDir, "__filters.json"), { force: true }),
  ]);

  // Write manifest.json.
  const manifestObj = {
    strategy,
    b0,
    dictBuckets,
    sharedBuckets,
    filterBuckets,
    fixedBatch: strategy === "proto-fixed-128" ? 128 : strategy === "proto-auto-fc" ? b0 : undefined,
    dedicatedTerms: termChunkMap.size,
  };
  const manifestJson = JSON.stringify(manifestObj);
  await writeFile(join(outDir, "manifest.json"), manifestJson, "utf8");
  const buildMs = Math.round((performance.now() - buildStart) * 10) / 10;

  // Measure physical disk footprint (file counts, bytes by component).
  const allFiles = (await readdir(outDir, { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
  let totalBytes = 0;
  let dictBytes = 0;
  let filterBytes = 0;
  let postingBytes = 0;
  for (const f of allFiles) {
    const full = join(f.parentPath, f.name);
    const sz = (await stat(full)).size;
    totalBytes += sz;
    if (full.includes("/terms/")) dictBytes += sz;
    else if (full.includes("/filters/")) filterBytes += sz;
    else if (full.includes("/postings/")) postingBytes += sz;
  }

  return {
    strategy,
    b0,
    buildMs,
    files: allFiles.length,
    indexBytes: totalBytes,
    manifestBytes: Buffer.byteLength(manifestJson),
    dictBytes,
    filterBytes,
    postingBytes,
    dedicatedTerms: termChunkMap.size,
    sharedBuckets,
  };
}

/** Pre-indexes physical file paths inside `outDir` once so timed query loops do zero `readdir` work. */
export async function indexPrototypeDir(outDir) {
  const allFiles = (await readdir(outDir, { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
  const pathMap = new Map();
  for (const f of allFiles) {
    const full = join(f.parentPath, f.name);
    const rel = full.slice(outDir.length + 1);
    const m = /^(terms|filters|postings)\/(?:bucket|file_no)=(\d+)\/.+\.parquet$/.exec(rel);
    if (m) pathMap.set(`${m[1]}/${m[2]}`, rel);
  }
  return pathMap;
}

/**
 * Opens a built prototype index using a pluggable `fetchFile(relPath)` transport
 * (supporting both local payload measurement and controlled localhost HTTP).
 * Mirrors SDB's exact `read` (cached) vs `stream` (uncached + in-flight dedup) semantics!
 */
export async function openPrototypeClient(outDir, fetchFile, preindexedMap) {
  const pathMap = preindexedMap ?? (await indexPrototypeDir(outDir));

  const manifestBuf = await fetchFile("manifest.json");
  const manifest = JSON.parse(Buffer.from(manifestBuf).toString("utf8"));

  const cache = new Map(); // `read` cache (dictionary + filters)
  const active = new Map(); // `stream` in-flight dedup

  async function decodeParquet(relPath) {
    const buf = await fetchFile(relPath);
    if (!buf) return [];
    const ab = buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return parquetReadObjects({ file: ab, compressors, utf8: false });
  }

  function stream(logicalKey) {
    const rel = pathMap.get(logicalKey);
    if (!rel) return Promise.resolve([]);
    let pending = active.get(rel);
    if (!pending) {
      pending = decodeParquet(rel).finally(() => {
        if (active.get(rel) === pending) active.delete(rel);
      });
      active.set(rel, pending);
    }
    return pending;
  }

  async function readCached(logicalKey) {
    if (cache.has(logicalKey)) return cache.get(logicalKey);
    const rows = await stream(logicalKey);
    cache.set(logicalKey, rows);
    return rows;
  }

  const maxParallel = manifest.strategy === "var-geom-seq" ? 1 : 32;
  const cursors = new WeakMap();

  async function page(text, { limit = 20, cursor, where } = {}) {
    const wanted = normalize(text);
    if (Array.from(wanted).length < 2) throw new Error("contains requires >= 2 chars");
    const filterVal = where?.category;
    const queryKey = JSON.stringify([text, filterVal ?? null]);

    let state;
    if (cursor !== undefined) {
      const prev = cursors.get(cursor);
      if (!prev || prev.queryKey !== queryKey) throw new Error("invalid cursor");
      state = { ...prev };
    } else {
      const tokens = bigramsOf(wanted);
      const buckets = new Set(tokens.map((t) => hashBucket(t, manifest.dictBuckets)));
      const dictParts = await Promise.all([...buckets].map((b) => readCached(`terms/${b}`)));
      const byTerm = new Map();
      for (const row of dictParts.flat()) {
        if (tokens.includes(row.g)) byTerm.set(row.g, row);
      }
      if (byTerm.size < tokens.length) {
        return { rows: [], nextCursor: undefined, hasMore: false, peakBufferRows: 0, rounds: 1 };
      }
      const rarest = [...byTerm.values()].sort((a, b) => Number(a.df) - Number(b.df) || (a.g < b.g ? -1 : 1))[0];
      const df = Number(rarest.df);
      const firstFile = rarest.first_file == null ? undefined : Number(rarest.first_file);

      let chunks = 1;
      if (firstFile !== undefined) {
        if (manifest.strategy === "proto-fixed-128" || manifest.strategy === "proto-auto-fc") {
          chunks = Math.ceil(df / manifest.fixedBatch);
        } else if (manifest.strategy === "var-geom-seq" || manifest.strategy === "var-geom-spec") {
          chunks = geometricPartition(df, manifest.b0, 2).length;
        } else if (manifest.strategy === "per-token-budget" || manifest.strategy === "per-token-oracle") {
          const b = Number(rarest.batch_rows);
          chunks = Math.ceil(df / b);
        } else if (manifest.strategy === "var-dp-train") {
          chunks = String(rarest.cuts).split(",").length;
        }
      }

      let selected;
      let initRounds = 1; // dictionary lookup round
      if (chunks > 1 && filterVal !== undefined && manifest.filterBuckets > 0) {
        const fk = rarest.g + ":" + filterVal;
        const fRows = await readCached(`filters/${hashBucket(fk, manifest.filterBuckets)}`);
        const hit = fRows.find((r) => r.g === fk);
        selected = hit ? hit.chunks.map(Number) : [];
        initRounds++;
      }
      state = {
        queryKey,
        term: rarest.g,
        firstFile,
        chunks: selected ? selected.length : chunks,
        selected,
        next: 0,
        buffer: [],
        offset: 0,
        initRounds,
      };
    }

    let width = limit === Infinity ? 32 : 1;
    let rounds = cursor === undefined ? state.initRounds : 0;
    let peakBufferRows = state.buffer.length;
    const result = [];
    for (;;) {
      while (state.offset < state.buffer.length) {
        const row = state.buffer[state.offset];
        if (row.title != null && normalize(row.title).includes(wanted)) {
          if (result.length === limit) {
            const nextCursor = {};
            cursors.set(nextCursor, { ...state });
            return { rows: result, nextCursor, hasMore: true, peakBufferRows, rounds };
          }
          result.push(row);
        }
        state.offset++;
      }
      if (state.next === state.chunks) {
        return { rows: result, nextCursor: undefined, hasMore: false, peakBufferRows, rounds };
      }
      const count = Math.min(width, state.chunks - state.next);
      rounds++;
      const batches = await Promise.all(
        Array.from({ length: count }, async (_, i) => {
          const idx = state.next + i;
          const chunk = state.selected ? state.selected[idx] : idx;
          const key = `${chunk}:${state.term}`;
          const fileNo =
            state.firstFile !== undefined
              ? state.firstFile + chunk
              : hashBucket(key, manifest.sharedBuckets);
          const raw = await stream(`postings/${fileNo}`);
          return raw
            .filter((r) => r.g === key && (filterVal === undefined || r.category === filterVal))
            .sort((a, b) => Number(a.sdb_rank) - Number(b.sdb_rank))
            .map((r) => ({ ...r, id: Number(r.id) }));
        }),
      );
      state.buffer = count === 1 ? batches[0] : batches.flat();
      state.next += count;
      width = Math.min(width * 2, maxParallel);
      state.offset = 0;
      peakBufferRows = Math.max(peakBufferRows, state.buffer.length);
    }
  }

  return { page, manifest };
}
