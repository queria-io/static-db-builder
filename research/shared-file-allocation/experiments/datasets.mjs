/**
 * Pinned dataset downloader, deterministic sampler, and unseen query suite
 * generator for Issue #134 (Shared & Dedicated File Allocation Study).
 *
 * Corpora (all commit-pinned, non-LFS, 20,000 rows each):
 *  - jp-addresses  (Mandated benchmark from #134; high-cardinality CJK + filterBy)
 *  - kengdic       (Unseen Holdout U1; Korean Hangul + English bilingual dictionary)
 *  - english-words (Unseen Holdout U2; pure 26-letter small-alphabet words)
 *  - nga-objects   (Unseen Holdout U3; wide 10-column museum catalog + filterBy)
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const SAMPLE_SEED = 20260134;
export const QUERY_SEED = 20260234;
export const TARGET_ROWS = 20_000;

export const DATASET_SPECS = {
  "jp-addresses": {
    id: "jp-addresses",
    role: "mandated-benchmark",
    label: "Geolonia Japanese Addresses (CJK high-cardinality + prefecture filter)",
    url: "https://raw.githubusercontent.com/geolonia/japanese-addresses/384a5b52472363416275ac6c3e30a678b6b1252d/data/latest.csv",
    cacheFile: "jp-addresses.csv",
    filterColumn: "pref",
    columns: ["id", "title", "pref", "city"],
  },
  kengdic: {
    id: "kengdic",
    role: "unseen-holdout-u1",
    label: "Kengdic Korean-English Dictionary (Unseen U1, high-cardinality Hangul)",
    url: "https://raw.githubusercontent.com/garfieldnate/kengdic/793de2369c9a98b944154eb4695d26854d2de59b/kengdic.tsv",
    cacheFile: "kengdic.tsv",
    filterColumn: null,
    columns: ["id", "title", "hanja", "gloss"],
  },
  "english-words": {
    id: "english-words",
    role: "unseen-holdout-u2",
    label: "DWYL English Words Alpha (Unseen U2, extreme small 26-letter alphabet)",
    url: "https://raw.githubusercontent.com/dwyl/english-words/20f5cc9b3f0ccc8ce45d814c532b7c2031bba31c/words_alpha.txt",
    cacheFile: "words_alpha.txt",
    filterColumn: null,
    columns: ["id", "title"],
  },
  "nga-objects": {
    id: "nga-objects",
    role: "unseen-holdout-u3",
    label: "National Gallery of Art Objects (Unseen U3, wide 10-column + classification filter)",
    url: "https://raw.githubusercontent.com/NationalGalleryOfArt/opendata/d9ec21b4df30a1a0bfbcba79bef8556493507694/data/objects.csv",
    cacheFile: "nga-objects.csv",
    filterColumn: "classification",
    columns: [
      "id",
      "title",
      "classification",
      "attribution",
      "displaydate",
      "medium",
      "dimensions",
      "creditline",
      "departmentabbr",
      "subclassification",
    ],
  },
};

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normalizeText(s) {
  return String(s ?? "").normalize("NFKC").toLowerCase();
}

export function bigramsOf(s) {
  const norm = normalizeText(s);
  const out = new Set();
  for (let i = 0; i + 1 < norm.length; i++) {
    out.add(norm.slice(i, i + 2));
  }
  return [...out];
}

function csvEscape(v) {
  if (typeof v === "number") return String(v);
  const s = String(v ?? "").replace(/[\r\n\u0000]+/g, " ");
  return `"${s.replaceAll('"', '""')}"`;
}

/** RFC-4180 streaming CSV parser handling quoted fields and embedded newlines. */
function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

async function fetchCached(url, cachePath) {
  if (existsSync(cachePath)) return readFile(cachePath, "utf8");
  const res = await fetch(url, { headers: { "user-agent": "static-db-builder-research-134" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const text = await res.text();
  await writeFile(cachePath, text, "utf8");
  return text;
}

function samplePreservingOrder(items, limit, seed) {
  if (items.length <= limit) return items;
  const rng = mulberry32(seed);
  const scored = items.map((item, idx) => ({ idx, key: rng() }));
  scored.sort((a, b) => a.key - b.key);
  const picked = scored
    .slice(0, limit)
    .sort((a, b) => a.idx - b.idx)
    .map((x) => items[x.idx]);
  return picked;
}

export async function prepareDataset(datasetId, workDir) {
  const spec = DATASET_SPECS[datasetId];
  if (!spec) throw new Error(`Unknown dataset: ${datasetId}`);
  const cacheDir = join(workDir, "cache");
  await mkdir(cacheDir, { recursive: true });
  const raw = await fetchCached(spec.url, join(cacheDir, spec.cacheFile));

  let parsed = [];
  if (datasetId === "jp-addresses") {
    const rows = parseCsvRows(raw);
    const header = rows[0].map((h) => h.trim());
    const iPref = header.indexOf("都道府県名");
    const iCity = header.indexOf("市区町村名");
    const iTown = header.indexOf("大字町丁目名");
    const iSub = header.indexOf("小字・通称名");
    if (iPref < 0 || iCity < 0 || iTown < 0) throw new Error("Unexpected jp-addresses header: " + header.join(","));
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || r.length <= iTown) continue;
      const pref = (r[iPref] || "").trim();
      const city = (r[iCity] || "").trim();
      const town = (r[iTown] || "").trim();
      const sub = iSub >= 0 ? (r[iSub] || "").trim() : "";
      const title = `${pref}${city}${town}${sub}`.trim();
      if (!title || !pref) continue;
      parsed.push({ title, pref, city });
    }
  } else if (datasetId === "kengdic") {
    const lines = raw.split(/\r?\n/);
    const header = lines[0].split("\t").map((h) => h.trim().toLowerCase());
    const iSurf = header.indexOf("surface");
    const iHanja = header.indexOf("hanja");
    const iGloss = header.indexOf("gloss");
    if (iSurf < 0) throw new Error("Unexpected kengdic header: " + header.join(","));
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue;
      const cols = lines[i].split("\t");
      const surf = (cols[iSurf] || "").trim();
      const hanja = iHanja >= 0 ? (cols[iHanja] || "").trim() : "";
      const gloss = iGloss >= 0 ? (cols[iGloss] || "").trim() : "";
      if (surf.length < 2) continue;
      const title = gloss ? `${surf} ${gloss}` : surf;
      parsed.push({ title: title.slice(0, 140), hanja, gloss: gloss.slice(0, 120) });
    }
  } else if (datasetId === "english-words") {
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      const w = line.trim().toLowerCase();
      if (w.length >= 4 && /^[a-z]+$/.test(w)) {
        parsed.push({ title: w });
      }
    }
  } else if (datasetId === "nga-objects") {
    const rows = parseCsvRows(raw);
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const idx = (name) => header.indexOf(name);
    const iTitle = idx("title");
    const iClass = idx("classification");
    const iAttr = idx("attribution");
    const iDate = idx("displaydate");
    const iMed = idx("medium");
    const iDim = idx("dimensions");
    const iCred = idx("creditline");
    const iDept = idx("departmentabbr");
    const iSub = idx("subclassification");
    if (iTitle < 0 || iClass < 0) throw new Error("Unexpected NGA header: " + header.slice(0, 15).join(","));
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || r.length <= Math.max(iTitle, iClass)) continue;
      const title = (r[iTitle] || "").trim();
      const classification = (r[iClass] || "").trim();
      if (title.length < 3 || !classification) continue;
      parsed.push({
        title: title.slice(0, 180),
        classification,
        attribution: (r[iAttr] || "").trim().slice(0, 120),
        displaydate: (r[iDate] || "").trim().slice(0, 60),
        medium: (r[iMed] || "").trim().slice(0, 160),
        dimensions: (r[iDim] || "").trim().slice(0, 100),
        creditline: (r[iCred] || "").trim().slice(0, 160),
        departmentabbr: (r[iDept] || "").trim().slice(0, 40),
        subclassification: (r[iSub] || "").trim().slice(0, 80),
      });
    }
  }

  const sampled = samplePreservingOrder(parsed, TARGET_ROWS, SAMPLE_SEED);
  const rows = sampled.map((r, i) => ({ id: i + 1, ...r }));

  const csvLines = [spec.columns.join(",")];
  for (const r of rows) {
    csvLines.push(spec.columns.map((col) => csvEscape(r[col] ?? "")).join(","));
  }
  const csvContent = csvLines.join("\n") + "\n";
  const csvPath = join(workDir, `${datasetId}.prepared.csv`);
  await writeFile(csvPath, csvContent, "utf8");
  const sha256 = createHash("sha256").update(csvContent).digest("hex");

  const distinctBigrams = new Set();
  for (const r of rows) {
    for (const bg of bigramsOf(r.title)) distinctBigrams.add(bg);
  }

  return {
    ...spec,
    rows,
    rowCount: rows.length,
    csvPath,
    sha256,
    distinctBigrams: distinctBigrams.size,
  };
}

/**
 * Generates deterministic unseen `typing` (short 2-4 char), `lookup` (longer 6-12 char),
 * and optional `filtered` query suites with exact brute-force ground truth.
 */
export function buildQuerySuites(dataset) {
  const rng = mulberry32(QUERY_SEED + dataset.id.length * 997);
  const normTitles = dataset.rows.map((r) => normalizeText(r.title));
  const filterVals = dataset.filterColumn ? dataset.rows.map((r) => String(r[dataset.filterColumn])) : null;

  function groundTruth(term, whereVal = null) {
    const needle = normalizeText(term);
    const ids = [];
    for (let i = 0; i < normTitles.length; i++) {
      if (whereVal !== null && filterVals[i] !== whereVal) continue;
      if (normTitles[i].includes(needle)) ids.push(dataset.rows[i].id);
    }
    return ids;
  }

  function sampleMix(count, minLen, maxLen, seenTerms) {
    const queries = [];
    let attempts = 0;
    while (queries.length < count && attempts < count * 40) {
      attempts++;
      const row = dataset.rows[Math.floor(rng() * dataset.rows.length)];
      const norm = normalizeText(row.title).trim();
      if (norm.length < minLen) continue;
      const hi = Math.min(maxLen, norm.length);
      const len = minLen + Math.floor(rng() * (hi - minLen + 1));
      const start = Math.floor(rng() * (norm.length - len + 1));
      const term = norm.slice(start, start + len).trim();
      if (term.length < minLen || seenTerms.has(term)) continue;
      const bgs = bigramsOf(term);
      if (bgs.length < 1) continue;
      seenTerms.add(term);
      const expected = groundTruth(term);
      queries.push({ term, where: null, bigrams: bgs.length, matches: expected.length, expected });
    }
    // Add 10 deterministic zero-match queries (5 short / 5 longer with absent bigrams)
    const absentBase = [
      "qz9x", "vv8w", "xk7j", "zz5q", "jq4v",
      "qz9xvv8w", "xk7jzz5q", "jq4vqz9x", "ww6zkk3p", "yy2qxx9m",
    ];
    const startIdx = minLen <= 4 ? 0 : 5;
    for (let i = 0; i < 5; i++) {
      const term = absentBase[startIdx + i];
      const expected = groundTruth(term);
      queries.push({ term, where: null, bigrams: bigramsOf(term).length, matches: expected.length, expected });
    }
    return queries;
  }

  const seen = new Set();
  const isCjk = dataset.id === "jp-addresses" || dataset.id === "kengdic";
  const typing = sampleMix(150, 2, isCjk ? 3 : 4, seen);
  const lookup = sampleMix(150, isCjk ? 5 : 6, isCjk ? 10 : 12, seen);

  const filtered = [];
  if (dataset.filterColumn) {
    // Pick top 10 filter values by frequency
    const freq = new Map();
    for (const v of filterVals) freq.set(v, (freq.get(v) || 0) + 1);
    const topVals = [...freq.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([v]) => v);
    const fSeen = new Set();
    let attempts = 0;
    while (filtered.length < 30 && attempts < 1000) {
      attempts++;
      const base = (attempts % 2 === 0 ? typing : lookup)[Math.floor(rng() * 150)];
      const whereVal = topVals[Math.floor(rng() * topVals.length)];
      const key = `${base.term}|||${whereVal}`;
      if (fSeen.has(key)) continue;
      fSeen.add(key);
      const expected = groundTruth(base.term, whereVal);
      filtered.push({
        term: base.term,
        where: whereVal,
        bigrams: base.bigrams,
        matches: expected.length,
        expected,
      });
    }
  }

  return { typing, lookup, filtered };
}
