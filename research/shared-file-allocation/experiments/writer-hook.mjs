/**
 * In-memory writer hook for Issue #134 (`node --import ./experiments/writer-hook.mjs`).
 *
 * Patches `dist/plugins/engine/parquet/planner/write.js` purely in memory — ZERO
 * modifications to `src/` — allowing real `buildProject` + DuckDB Parquet V2+Zstd
 * builds across all 7 candidate placement/sharding strategies while keeping
 * `postingRows: "auto"` and candidate row order strictly unchanged.
 *
 * Controlled via `globalThis.__sdb134Strategy`:
 *   - "auto-baseline"       : current SDB writer untouched
 *   - "fixed-thresh-32"     : current buckets, promote short lists with df > 32
 *   - "df-budget"           : current buckets, promote top K=512 short lists by df
 *   - "bucket-aware-budget" : current buckets, promote top K=512 short lists by exact bucket-aware gain
 *   - "sizing-excess1"      : PR #137 "Excess 1" rule (B_S = V_S/H_S, B_D = V_D/H_D, own = H_S/r_S)
 *   - "shared-only-unified" : separated B_S (V_S/H_S) + multi-key HTTP/1.1-aware B_D, NO short-list promotion
 *   - "unified-joint"       : separated B_S + multi-key HTTP/1.1-aware B_D + real DuckDB-probed encoded-dict guard
 */

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import {
  REFERENCE_NETWORKS,
  expectedDictRound1,
  planDictionaryBuckets,
  sharedBucketsFor,
  solveBucketAwareExact,
  uniformKWeights,
} from "../solver.mjs";

const EXTRA_BUDGET_K = 512;

/** Calibrates two-point affine Parquet V2+Zstd model (H, r) from real DuckDB writes. */
async function calibrateAffine(sampleFn, totalRows) {
  const n1 = Math.min(64, Math.max(8, Math.floor(totalRows / 4)));
  const n2 = Math.min(256, Math.max(n1 * 2, totalRows));
  if (n2 <= n1) {
    const b = await sampleFn(totalRows);
    return { header: b, row: 1 };
  }
  const [small, large] = [await sampleFn(n1), await sampleFn(n2)];
  const row = Math.max(0.5, (large - small) / (n2 - n1));
  const header = Math.max(256, small - n1 * row);
  return { header, row };
}

/** Called by the hooked writer for each automatic hash table. */
export async function planTable({
  db,
  name,
  table,
  slots,
  planned,
  relation,
  batch,
  sample,
  sizeFn,
  quote,
  temp,
  codec,
}) {
  const mode = globalThis.__sdb134Strategy ?? "auto-baseline";
  const telemetry = (globalThis.__sdb134Telemetry ??= {});

  if (mode === "auto-baseline") {
    if (table.postings) telemetry.postings = { mode, B_S: planned, promotedShort: 0 };
    if (/[.]terms$/.test(name)) telemetry.dictionary = { mode, B_D: planned };
    return { files: planned, customPromoted: null };
  }

  const read = async (sql) => (await db.runAndReadAll(sql)).getRows();

  // --- POSTINGS TABLE (.rare) ---
  if (table.postings) {
    const dictionary = relation(table.postings.dictionary);
    const allRows = (await read(`select g, df from ${dictionary} order by df desc, g`)).map(([g, df]) => ({
      g: String(g),
      df: Number(df),
    }));
    const longTerms = allRows.filter((t) => t.df > batch);
    const shortTerms = allRows.filter((t) => t.df <= batch);
    const longFiles = longTerms.reduce((s, t) => s + Math.ceil(t.df / batch), 0);

    // Strategies keeping current shared buckets (fixed-thresh-32, df-budget, bucket-aware-budget)
    if (mode === "fixed-thresh-32" || mode === "df-budget" || mode === "bucket-aware-budget") {
      const B_S = planned;
      const availableExtra = Math.max(0, slots - B_S - longFiles);
      let promotedShort = [];

      if (mode === "fixed-thresh-32") {
        const cands = shortTerms.filter((t) => t.df > 32);
        promotedShort = cands.slice(0, availableExtra).map((t) => t.g);
      } else if (mode === "df-budget") {
        const budget = Math.min(EXTRA_BUDGET_K, availableExtra);
        promotedShort = shortTerms.slice(0, budget).map((t) => t.g);
      } else if (mode === "bucket-aware-budget") {
        const budget = Math.min(EXTRA_BUDGET_K, availableExtra);
        if (budget > 0 && shortTerms.length > 0) {
          const hashed = await read(
            `select g, df, sdb_hash('0:' || g, ${sizeFn(B_S)}) as b from ${dictionary} where df <= ${batch}`,
          );
          const items = hashed.map(([g, df, b]) => ({
            id: String(g),
            d: Number(df),
            w: Number(df), // w_i = d_i (row-weighted monotone access)
            postBucket: Number(b),
          }));
          const solved = solveBucketAwareExact({
            items,
            B_D: 1,
            B_S,
            H_D: 1000,
            V_D: 1000,
            H_S: 1000,
            r_S: 10,
            maxExtraFiles: budget,
          });
          const best = solved.byBudget[Math.min(budget, solved.byBudget.length - 1)];
          promotedShort = Array.from(best.promotedSet).map((idx) => items[idx].id);
        }
      }

      telemetry.postings = {
        mode,
        B_S,
        batch,
        longFiles,
        promotedShort: promotedShort.length,
        availableExtra,
      };
      return { files: B_S, customPromoted: new Set(promotedShort) };
    }

    // Calibrate shared posting Parquet V2+Zstd (H_S, r_S)
    const shortRowSum = shortTerms.reduce((s, t) => s + t.df, 0);
    if (shortRowSum <= 256) {
      telemetry.postings = { mode, B_S: planned, batch, longFiles, promotedShort: 0 };
      return { files: planned, customPromoted: new Set() };
    }
    const from = `(select i.* from sdb_input i join ${dictionary} d on i.g = '0:' || d.g where d.df <= ${batch})`;
    const fitted = await calibrateAffine((n) => sample(from, n), shortRowSum);
    const H_S = fitted.header;
    const r_S = fitted.row;

    // 1. PR #137 "Excess 1" rule
    if (mode === "sizing-excess1") {
      for (let excess = 1; ; excess *= 2) {
        const own = Math.min(batch, Math.max(1, Math.round((excess * H_S) / r_S)));
        let sharedRows = 0;
        let dedicatedFiles = longFiles;
        const promoted = [];
        for (const t of shortTerms) {
          if (t.df > own) {
            dedicatedFiles += 1;
            promoted.push(t.g);
          } else {
            sharedRows += t.df;
          }
        }
        const B_S = sharedRows ? sharedBucketsFor(sharedRows, { H_S, r_S }, Number.MAX_SAFE_INTEGER, excess) : 1;
        if (B_S + dedicatedFiles <= slots || B_S === 1) {
          const finalBS = Math.min(B_S, Math.max(1, 2 ** Math.floor(Math.log2(Math.max(1, slots)))));
          const capPromoted = promoted.slice(0, Math.max(0, slots - finalBS - longFiles));
          telemetry.postings = {
            mode,
            B_S: finalBS,
            batch,
            H_S: Math.round(H_S),
            r_S: Math.round(r_S * 100) / 100,
            own,
            excess,
            longFiles,
            promotedShort: capPromoted.length,
          };
          return { files: finalBS, customPromoted: new Set(capPromoted) };
        }
      }
    }

    // 2. Shared-only unified: size B_S via V_S / H_S, NO short-list promotion (delta V_D = 0)
    if (mode === "shared-only-unified") {
      const maxSharedSlots = Math.max(1, slots - longFiles);
      const B_S = sharedBucketsFor(shortRowSum, { H_S, r_S }, maxSharedSlots, 1);
      telemetry.postings = {
        mode,
        B_S,
        batch,
        H_S: Math.round(H_S),
        r_S: Math.round(r_S * 100) / 100,
        own: batch,
        longFiles,
        promotedShort: 0,
      };
      return { files: B_S, customPromoted: new Set() };
    }

    // 3. Unified-joint: size B_S + real DuckDB-probed encoded dictionary guard before promoting short lists!
    if (mode === "unified-joint") {
      // First compute no-promotion baseline (shared-only B_S0)
      const maxSharedSlots0 = Math.max(1, slots - longFiles);
      const B_S0 = sharedBucketsFor(shortRowSum, { H_S, r_S }, maxSharedSlots0, 1);

      // Candidate short lists with df > own = round(H_S / r_S)
      let own = Math.min(batch, Math.max(1, Math.round(H_S / r_S)));
      let excess = 1;
      let candPromoted = [];
      let candSharedRows = 0;
      let candBS = B_S0;
      for (; ; excess *= 2) {
        own = Math.min(batch, Math.max(1, Math.round((excess * H_S) / r_S)));
        candPromoted = [];
        candSharedRows = 0;
        for (const t of shortTerms) {
          if (t.df > own) candPromoted.push(t);
          else candSharedRows += t.df;
        }
        const dedFiles = longFiles + candPromoted.length;
        candBS = candSharedRows
          ? sharedBucketsFor(candSharedRows, { H_S, r_S }, Number.MAX_SAFE_INTEGER, excess)
          : 1;
        if (candBS + dedFiles <= slots || candBS === 1) break;
      }

      let acceptPromotion = false;
      let probeDictBaseBytes = 0;
      let probeDictPromotedBytes = 0;
      let measuredDeltaVD = 0;
      let estPostingSavings = 0;
      let estDictPenalty = 0;

      if (candPromoted.length > 0 && candBS + longFiles + candPromoted.length <= slots) {
        // Real DuckDB probe: measure actual compressed .terms size with ONLY long terms vs long + candPromoted!
        const probePath = quote(temp + "/dict_probe.parquet");
        const dictCodec = "zstd, compression_level 3, parquet_version v2";
        const baseStat = await db.runAndReadAll(
          `copy (select g, df, case when df > ${batch} then row_number() over (order by g)::int else null::int end as first_file from ${dictionary} order by g) to '${probePath}' (format parquet, compression ${dictCodec}, return_stats)`,
        );
        probeDictBaseBytes = Number(baseStat.getRowObjects()[0].file_size_bytes);

        const promStat = await db.runAndReadAll(
          `copy (select g, df, case when df > ${own} then row_number() over (order by g)::int else null::int end as first_file from ${dictionary} order by g) to '${probePath}' (format parquet, compression ${dictCodec}, return_stats)`,
        );
        probeDictPromotedBytes = Number(promStat.getRowObjects()[0].file_size_bytes);
        measuredDeltaVD = Math.max(0, probeDictPromotedBytes - probeDictBaseBytes);

        // Estimate dictionary B_D via Theorem 1 planner to compute exact multi-key touch probability!
        const dictRowsCount = allRows.length;
        const estHD = 1400;
        const estVD = Math.max(1, probeDictBaseBytes - estHD);
        const dictPlan = planDictionaryBuckets({
          V_D: estVD,
          H_D: estHD,
          maxBuckets: Math.max(1, Math.floor(slots / 4)),
          network: REFERENCE_NETWORKS.N3_H1,
        });
        const touchProb = expectedDictRound1({
          B_D: dictPlan.B_D,
          V_D: estVD,
          H_D: estHD,
          kWeights: uniformKWeights(8),
          network: REFERENCE_NETWORKS.N3_H1,
        }).touchProb;
        estDictPenalty = touchProb * measuredDeltaVD;

        // Compare expected Round-2 short-list posting bytes:
        //   No-promotion (B_S0 shared buckets) vs Promotion (candBS shared buckets + candPromoted dedicated)
        // Under row-weighted short-list reads (w_t = d_t / shortRowSum):
        const noPromWaste = (shortRowSum * r_S) / B_S0;
        const remShare = candSharedRows / Math.max(1, shortRowSum);
        const promWaste = remShare * ((candSharedRows * r_S) / candBS);
        estPostingSavings = noPromWaste - promWaste;

        // Accept promotion ONLY when posting savings strictly exceed 1.15x the measured Round-1 dictionary penalty!
        acceptPromotion = estPostingSavings > estDictPenalty * 1.15;
      }

      const finalBS = acceptPromotion ? candBS : B_S0;
      const finalPromoted = acceptPromotion ? candPromoted.map((t) => t.g) : [];
      telemetry.postings = {
        mode,
        B_S: finalBS,
        B_S0,
        candBS,
        batch,
        H_S: Math.round(H_S),
        r_S: Math.round(r_S * 100) / 100,
        own: acceptPromotion ? own : batch,
        candOwn: own,
        longFiles,
        candPromotedCount: candPromoted.length,
        promotedShort: finalPromoted.length,
        probeDictBaseBytes,
        probeDictPromotedBytes,
        measuredDeltaVD,
        estPostingSavings: Math.round(estPostingSavings),
        estDictPenalty: Math.round(estDictPenalty),
        promotionAccepted: acceptPromotion,
      };
      return { files: finalBS, customPromoted: new Set(finalPromoted) };
    }
  }

  // --- DICTIONARY (.terms) & FILTER DIRECTORY (.filters) ---
  if (/[.]terms$/.test(name)) {
    const [[rows]] = await read("select count(*) from sdb_input");
    const nRows = Number(rows);
    if (nRows <= 128) {
      telemetry.dictionary = { mode, B_D: 1, rows: nRows };
      return { files: 1, customPromoted: null };
    }
    const fitted = await calibrateAffine((n) => sample("sdb_input", n), nRows);
    const H_D = fitted.header;
    const V_D = nRows * fitted.row;
    const maxB = Math.max(1, 2 ** Math.floor(Math.log2(Math.max(1, slots))));

    if (mode === "sizing-excess1") {
      const B_D = sharedBucketsFor(nRows, { H_S: H_D, r_S: fitted.row }, maxB, 1);
      telemetry.dictionary = { mode, B_D, rows: nRows, H_D: Math.round(H_D), V_D: Math.round(V_D) };
      return { files: B_D, customPromoted: null };
    }
    if (mode === "shared-only-unified" || mode === "unified-joint") {
      const plan = planDictionaryBuckets({
        V_D,
        H_D,
        maxBuckets: maxB,
        kMax: 8,
        network: REFERENCE_NETWORKS.N3_H1,
      });
      telemetry.dictionary = {
        mode,
        B_D: plan.B_D,
        rows: nRows,
        H_D: Math.round(H_D),
        V_D: Math.round(V_D),
        worstKLatencyRatio: Math.round(plan.worstKLatencyRatio * 1000) / 1000,
        worstKBytesRatio: Math.round(plan.worstKBytesRatio * 1000) / 1000,
      };
      return { files: plan.B_D, customPromoted: null };
    }
    telemetry.dictionary = { mode, B_D: planned, rows: nRows };
    return { files: planned, customPromoted: null };
  }

  if (/[.]filters$/.test(name)) {
    if (mode === "sizing-excess1" || mode === "shared-only-unified" || mode === "unified-joint") {
      const [[rows]] = await read("select count(*) from sdb_input");
      const nRows = Number(rows);
      if (nRows <= 128) return { files: 1, customPromoted: null };
      const fitted = await calibrateAffine((n) => sample("sdb_input", n), nRows);
      const maxB = Math.max(1, 2 ** Math.floor(Math.log2(Math.max(1, slots))));
      const B_F = sharedBucketsFor(nRows, { H_S: fitted.header, r_S: fitted.row }, maxB, 1);
      telemetry.filters = { mode, B_F, rows: nRows };
      return { files: B_F, customPromoted: null };
    }
  }

  return { files: planned, customPromoted: null };
}

registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith("/dist/plugins/engine/parquet/planner/write.js")) return result;
    let source = String(result.source);
    const replace = (before, count, after) => {
      assert.equal(source.split(before).length, count + 1, `Hook anchor mismatch: ${before}`);
      source = source.replaceAll(before, () => after);
    };

    replace(
      "const buckets = override ?? defaultBuckets;",
      1,
      `
      const __sdb134 = await (await import("${import.meta.url}")).planTable({
        db,
        name,
        table: t,
        slots,
        planned: defaultBuckets,
        relation,
        sizeFn: size,
        quote,
        temp,
        codec: codec(name),
        batch: t.postings && (t.postings.rows === "auto" ? postingRows[name] : t.postings.rows),
        sample: async (from, n) => Number((await db.runAndReadAll(
          "copy (select * from " + from + " order by hash(g), g limit " + n + ") to '" +
          quote(temp + "/sdb134_sample.parquet") + "' (format parquet, compression " + codec(name) + ", return_stats)"
        )).getRowObjects()[0].file_size_bytes),
      });
      const buckets = override ?? __sdb134.files;`,
    );

    // After long terms (df > rows) receive their exact chunks, also assign 1 dedicated file
    // to any short term selected in `__sdb134.customPromoted`, and update `first_file` for all
    // terms present in `overrides` (without altering chunk boundaries or candidate order!).
    const firstFileRe =
      /if\s*\(overrides\.size\)\s*await\s+db\.run\(`update \$\{relation\(dictionary\)\}\s*set first_file = nullif\(sdb_lookup\('0:' \|\| g, 1\), 0\) where df > \$\{rows\}`\);/;
    assert.equal(
      (source.match(new RegExp(firstFileRe.source, "g")) || []).length,
      1,
      "Hook anchor mismatch: first_file update",
    );
    source = source.replace(
      firstFileRe,
      `if (__sdb134.customPromoted && __sdb134.customPromoted.size) {
        for (const term of __sdb134.customPromoted) {
          if (1 > slots - buckets - overrides.size) break;
          if (!overrides.has("0:" + term)) {
            overrides.set("0:" + term, buckets + overrides.size);
          }
        }
      }
      if (overrides.size)
        await db.run(\`update \${relation(dictionary)} set first_file = nullif(sdb_lookup('0:' || g, 1), 0)\`);`,
    );

    return { ...result, source };
  },
});
