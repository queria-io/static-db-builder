/**
 * Aggregates per-corpus JSON outputs from `run-study.mjs` into `results/summary.json`
 * and evaluates every frozen acceptance gate from `evaluation-plan.md` Section 6.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

function r3(v) {
  return Math.round(v * 1000) / 1000;
}

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);

const inputs = String(args.in || "").split(",").filter(Boolean);
const outPath = String(args.out || "research/shared-file-allocation/results/summary.json");

const corpora = [];
for (const file of inputs) {
  corpora.push(JSON.parse(await readFile(file, "utf8")));
}

const CANDIDATES = [
  "fixed-thresh-32",
  "df-budget",
  "bucket-aware-budget",
  "sizing-excess1",
  "shared-only-unified",
  "unified-joint",
];

const gateSummary = {};
for (const cand of CANDIDATES) {
  const byCorpus = {};
  let unseenFirstWins = 0;
  let allFirstSafe = true;
  let allFullSafe = true;
  let allHttpSafe = true;
  let allFootprintSafe = true;
  let allB1Safe = true;

  for (const c of corpora) {
    const baseB2 = c.budgets.B2["auto-baseline"];
    const ruleB2 = c.budgets.B2[cand];
    if (!ruleB2) continue;

    const typFirstRatio = r3(ruleB2.mixes.typing.firstBytesTotal / baseB2.mixes.typing.firstBytesTotal);
    const lkpFirstRatio = r3(ruleB2.mixes.lookup.firstBytesTotal / baseB2.mixes.lookup.firstBytesTotal);
    const typFullRatio = r3(ruleB2.mixes.typing.fullBytesTotal / baseB2.mixes.typing.fullBytesTotal);
    const lkpFullRatio = r3(ruleB2.mixes.lookup.fullBytesTotal / baseB2.mixes.lookup.fullBytesTotal);
    const idxRatio = r3(ruleB2.footprint.indexBytes / baseB2.footprint.indexBytes);
    const bldRatio = r3(ruleB2.buildMs / Math.max(1, baseB2.buildMs));

    if (c.dataset.role.startsWith("unseen") && typFirstRatio <= 0.9 && lkpFirstRatio <= 0.9) {
      unseenFirstWins++;
    }
    if (typFirstRatio > 1.0 || lkpFirstRatio > 1.0) allFirstSafe = false;
    if (typFullRatio > 1.0 || lkpFullRatio > 1.0) allFullSafe = false;
    if (ruleB2.footprint.files > 20000 || idxRatio > 2.5 || bldRatio > 2.0) allFootprintSafe = false;

    const httpRatios = {};
    for (const prof of ["N2-edge-cdn", "N3-mobile4g-h1", "N3-mobile4g-h2"]) {
      const pObj = c.httpBench?.[prof]?.candidates;
      if (pObj?.[cand] && pObj?.["auto-baseline"]) {
        const tr = r3(pObj[cand].typing.p95Ms / Math.max(0.1, pObj["auto-baseline"].typing.p95Ms));
        const lr = r3(pObj[cand].lookup.p95Ms / Math.max(0.1, pObj["auto-baseline"].lookup.p95Ms));
        httpRatios[prof] = { typingP95Ratio: tr, lookupP95Ratio: lr };
        if (tr > 1.05 || lr > 1.05) allHttpSafe = false;
      }
    }

    let b1Ratios = null;
    if (c.budgets.B1?.[cand] && c.budgets.B1?.["auto-baseline"]) {
      const b1Base = c.budgets.B1["auto-baseline"];
      const b1Rule = c.budgets.B1[cand];
      const b1Typ = r3(b1Rule.mixes.typing.firstBytesTotal / b1Base.mixes.typing.firstBytesTotal);
      const b1Lkp = r3(b1Rule.mixes.lookup.firstBytesTotal / b1Base.mixes.lookup.firstBytesTotal);
      b1Ratios = { typingFirstRatio: b1Typ, lookupFirstRatio: b1Lkp, files: b1Rule.footprint.files };
      if (b1Typ > 1.1 || b1Lkp > 1.1) allB1Safe = false;
    }

    byCorpus[c.dataset.id] = {
      role: c.dataset.role,
      typingFirstRatio: typFirstRatio,
      lookupFirstRatio: lkpFirstRatio,
      typingFullRatio: typFullRatio,
      lookupFullRatio: lkpFullRatio,
      files: ruleB2.footprint.files,
      indexBytesRatio: idxRatio,
      buildMsRatio: bldRatio,
      worstTyping: ruleB2.regressionsVsAuto.typing.worstFirst,
      worstLookup: ruleB2.regressionsVsAuto.lookup.worstFirst,
      lookupPctOver10: ruleB2.regressionsVsAuto.lookup.firstPagePctOver10,
      httpRatios,
      b1Ratios,
    };
  }

  const passedAllGates =
    unseenFirstWins >= 2 && allFirstSafe && allFullSafe && allHttpSafe && allFootprintSafe && allB1Safe;

  gateSummary[cand] = {
    unseenFirstWins,
    allFirstSafe,
    allFullSafe,
    allHttpSafe,
    allFootprintSafe,
    allB1Safe,
    passedAllGates,
    byCorpus,
  };
}

const summary = {
  generatedAt: new Date().toISOString(),
  corpora,
  gateSummary,
};

await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, JSON.stringify(summary, null, 2) + "\n", "utf8");
console.log(`Merged ${corpora.length} corpora into ${outPath}`);
