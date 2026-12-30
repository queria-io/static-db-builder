/**
 * Merges per-target Phase 2 JSON reports (`h1-optd.json`, `h2-jp.json`, `h3-tate.json`,
 * `stress.json`) into a single compact `summary.json` evaluating every pre-registered
 * metric, regression guard, and acceptance threshold from `../evaluation-plan.md`.
 *
 * Usage:
 *   node research/posting-partitioning/experiments/merge-results.mjs <results-dir>
 */

import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const round = (x, d = 3) => (Number.isFinite(x) ? Number(x.toFixed(d)) : null);

function computeWorstQueryRegressions(candidateDetails, baselineDetails) {
  const baseByKey = new Map(baselineDetails.map((d) => [`${d.term}|${d.where ?? ""}`, d]));
  let worstFirstRatio = { ratio: 0, term: null, where: null, candBytes: 0, baseBytes: 0 };
  let worstFullRatio = { ratio: 0, term: null, where: null, candBytes: 0, baseBytes: 0 };
  for (const c of candidateDetails) {
    const b = baseByKey.get(`${c.term}|${c.where ?? ""}`);
    if (!b || b.firstBytes === 0) continue;
    const fr = c.firstBytes / b.firstBytes;
    if (fr > worstFirstRatio.ratio) {
      worstFirstRatio = { ratio: round(fr), term: c.term, where: c.where, candBytes: c.firstBytes, baseBytes: b.firstBytes };
    }
    const fl = c.fullBytes / b.fullBytes;
    if (fl > worstFullRatio.ratio) {
      worstFullRatio = { ratio: round(fl), term: c.term, where: c.where, candBytes: c.fullBytes, baseBytes: b.fullBytes };
    }
  }
  return { worstFirstRatio, worstFullRatio };
}

function summarizeDataset(dsReport) {
  const b2Sdb = dsReport.localSdb.B2;
  const b1Sdb = dsReport.localSdb.B1;
  const b3Sdb = dsReport.localSdb.B3;
  const b2Proto = dsReport.prototypeRules.B2;
  const b1Proto = dsReport.prototypeRules.B1;

  const fixedB2 = b2Sdb.filter((r) => r.rule.startsWith("fixed-"));
  const bestFixedFirst = fixedB2.reduce((a, b) =>
    a.summary.K20.unseen.firstBytesTotal < b.summary.K20.unseen.firstBytesTotal ? a : b,
  );
  const bestFixedBalanced = fixedB2.reduce((a, b) =>
    a.summary.K20.unseen.byQTotal["0.5"] < b.summary.K20.unseen.byQTotal["0.5"] ? a : b,
  );
  const bestFixedFull = fixedB2.reduce((a, b) =>
    a.summary.K20.unseen.fullBytesTotal < b.summary.K20.unseen.fullBytesTotal ? a : b,
  );

  const autoCurrent = b2Sdb.find((r) => r.rule === "auto-current");
  const unbatched = b2Sdb.find((r) => r.rule === "unbatched");

  const tableRow = (r) => {
    if (r.feasible === false) {
      return { rule: r.rule, budget: r.budget, feasible: false, error: r.error };
    }
    const u = r.summary.K20.unseen;
    const f = r.summary.K20.filtered;
    const reg = autoCurrent ? computeWorstQueryRegressions(r.unseenDetailK20, autoCurrent.unseenDetailK20) : null;
    return {
      rule: r.rule,
      budget: r.budget,
      chosen: r.chosen ?? r.b0 ?? null,
      files: r.files,
      indexBytes: r.indexBytes,
      manifestBytes: r.manifestBytes,
      dictBytes: r.dictBytes,
      filterBytes: r.filterBytes,
      buildMs: r.buildMs,
      peakRssBytes: r.peakRssBytes ?? null,
      unseenFirstTotal: u.firstBytesTotal,
      unseenFirstMean: u.firstBytesMean,
      unseenFirstP50: u.firstBytesP50,
      unseenFirstP95: u.firstBytesP95,
      unseenBalancedQ05Total: u.byQTotal["0.5"],
      unseenQ08Total: u.byQTotal["0.8"],
      unseenFullTotal: u.fullBytesTotal,
      unseenFirstReads: u.firstReadsTotal,
      unseenFullReads: u.fullReadsTotal,
      unseenFirstRoundsMean: u.firstRoundsMean,
      filteredFirstTotal: f.firstBytesTotal,
      vsBestFixedFirst: round(u.firstBytesTotal / bestFixedFirst.summary.K20.unseen.firstBytesTotal),
      vsBestFixedQ05: round(u.byQTotal["0.5"] / bestFixedBalanced.summary.K20.unseen.byQTotal["0.5"]),
      vsAutoCurrentFirst: autoCurrent ? round(u.firstBytesTotal / autoCurrent.summary.K20.unseen.firstBytesTotal) : null,
      vsAutoCurrentQ05: autoCurrent ? round(u.byQTotal["0.5"] / autoCurrent.summary.K20.unseen.byQTotal["0.5"]) : null,
      vsAutoCurrentFull: autoCurrent ? round(u.fullBytesTotal / autoCurrent.summary.K20.unseen.fullBytesTotal) : null,
      vsUnbatchedFirst: unbatched ? round(u.firstBytesTotal / unbatched.summary.K20.unseen.firstBytesTotal) : null,
      worstRegVsAutoCurrent: reg,
    };
  };

  return {
    dataset: dsReport.dataset,
    probe: dsReport.probe,
    bestFeasibleFixedB2: {
      first: { rule: bestFixedFirst.rule, bytes: bestFixedFirst.summary.K20.unseen.firstBytesTotal },
      balancedQ05: { rule: bestFixedBalanced.rule, bytes: bestFixedBalanced.summary.K20.unseen.byQTotal["0.5"] },
      full: { rule: bestFixedFull.rule, bytes: bestFixedFull.summary.K20.unseen.fullBytesTotal },
    },
    localSdbB2: b2Sdb.map(tableRow),
    localSdbB1: b1Sdb.map(tableRow),
    localSdbB3: b3Sdb.map(tableRow),
    prototypeB2: b2Proto.map(tableRow),
    prototypeB1: b1Proto.map(tableRow),
    calibration: dsReport.calibration,
    httpBench: dsReport.httpBench,
    pageSizeSensitivityB2: Object.fromEntries(
      b2Sdb
        .filter((r) => r.summary.K10 && r.summary.K50)
        .map((r) => [
          r.rule,
          {
            K10First: r.summary.K10.unseen.firstBytesTotal,
            K20First: r.summary.K20.unseen.firstBytesTotal,
            K50First: r.summary.K50.unseen.firstBytesTotal,
          },
        ]),
    ),
  };
}

async function main() {
  const dir = resolve(process.argv[2] ?? "research/posting-partitioning/results");
  const targets = ["h1-optd", "h2-jp", "h3-tate", "stress"];
  const holdout = [];
  const stress = [];

  for (const t of targets) {
    const raw = JSON.parse(await readFile(join(dir, `${t}.json`), "utf8"));
    for (const ds of raw.datasets) {
      const s = summarizeDataset(ds);
      if (t === "stress") stress.push(s);
      else holdout.push(s);
    }
  }

  // Evaluate pre-registered acceptance thresholds (Section 6 of evaluation-plan.md) across H1-H3!
  const checks = holdout.map((h) => {
    const ac = h.localSdbB2.find((r) => r.rule === "auto-current");
    const afc = h.localSdbB2.find((r) => r.rule === "auto-fc");
    const pAfc = h.prototypeB2.find((r) => r.rule === "proto-auto-fc");
    const geom = h.prototypeB2.find((r) => r.rule === "var-geom-seq");
    const ptb = h.prototypeB2.find((r) => r.rule === "per-token-budget");
    const acB1 = h.localSdbB1.find((r) => r.rule === "auto-current");
    const afcB1 = h.localSdbB1.find((r) => r.rule === "auto-fc");
    const pAfcB1 = h.prototypeB1.find((r) => r.rule === "proto-auto-fc");
    const geomB1 = h.prototypeB1.find((r) => r.rule === "var-geom-seq");
    const n2 = h.httpBench?.profiles?.["N2-edge-cdn"]?.candidates ?? [];
    const n3 = h.httpBench?.profiles?.["N3-mobile4g-h1"]?.candidates ?? [];
    const findHttp = (arr, rule) => arr.find((c) => c.rule === rule);
    const protoDenom = pAfc ?? afc;
    const protoDenomB1 = pAfcB1 ?? afcB1;
    return {
      dataset: h.dataset.id,
      autoCurrentChosen: ac.chosen,
      autoFcChosen: afc.chosen,
      autoCurrentVsBestFixedFirst: ac.vsBestFixedFirst,
      autoCurrentVsBestFixedQ05: ac.vsBestFixedQ05,
      autoFcVsAutoCurrentFirst: afc.vsAutoCurrentFirst,
      autoFcVsAutoCurrentQ05: afc.vsAutoCurrentQ05,
      autoFcVsAutoCurrentFull: afc.vsAutoCurrentFull,
      autoFcBuildRatio: round(afc.buildMs / Math.max(1, ac.buildMs)),
      autoFcManifestDiffBytes: afc.manifestBytes - ac.manifestBytes,
      autoFcN2P95Ratio:
        findHttp(n2, "auto-fc") && findHttp(n2, "auto-current")
          ? round(findHttp(n2, "auto-fc").coldP95Ms / Math.max(1, findHttp(n2, "auto-current").coldP95Ms))
          : null,
      autoFcN3P95Ratio:
        findHttp(n3, "auto-fc") && findHttp(n3, "auto-current")
          ? round(findHttp(n3, "auto-fc").coldP95Ms / Math.max(1, findHttp(n3, "auto-current").coldP95Ms))
          : null,
      geomVsProtoAutoFcFirst: round(geom.unseenFirstTotal / protoDenom.unseenFirstTotal),
      geomVsProtoAutoFcQ05: round(geom.unseenBalancedQ05Total / protoDenom.unseenBalancedQ05Total),
      geomVsProtoAutoFcFull: round(geom.unseenFullTotal / protoDenom.unseenFullTotal),
      geomFilesReductionVsProtoAutoFc: round(protoDenom.files / Math.max(1, geom.files)),
      geomN2P95VsProtoAutoFcRatio:
        findHttp(n2, "var-geom-seq") && findHttp(n2, "proto-auto-fc")
          ? round(findHttp(n2, "var-geom-seq").coldP95Ms / Math.max(1, findHttp(n2, "proto-auto-fc").coldP95Ms))
          : null,
      geomB1VsProtoAutoFcB1First:
        geomB1 && protoDenomB1?.unseenFirstTotal ? round(geomB1.unseenFirstTotal / protoDenomB1.unseenFirstTotal) : null,
      geomB1Files: geomB1?.files ?? null,
      protoAutoFcB1Files: pAfcB1?.files ?? null,
      autoCurrentB1Files: acB1?.files ?? null,
      perTokenVsProtoAutoFcFirst: round(ptb.unseenFirstTotal / protoDenom.unseenFirstTotal),
    };
  });

  const summary = {
    generatedAt: new Date().toISOString(),
    holdout,
    stress,
    acceptanceChecks: checks,
  };
  await writeFile(join(dir, "summary.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
  console.error("Wrote merged summary to", join(dir, "summary.json"));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
