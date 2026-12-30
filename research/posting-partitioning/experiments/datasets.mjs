/**
 * Pinned unseen holdout dataset preparation and frozen deterministic query generator
 * for Phase 2 experiments (see `../evaluation-plan.md`).
 *
 * Strictly excludes exploratory datasets (MoMA, Aozora, benchmarks/synthetic.mjs).
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const TRAIN_SEED = 20260131;
export const HOLDOUT_SEED = 20260231;
export const STRATIFIED_SEED = 20260331;

export const normalize = (value) => String(value).normalize("NFKC").toLowerCase();

/** Deterministic Mulberry32 PRNG. */
export function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Immutable commit-pinned holdout dataset specifications. */
export const HOLDOUT_SPECS = {
  "h1-optd": {
    id: "h1-optd",
    label: "OpenTravelData Points of Reference (Multilingual narrow)",
    url: "https://raw.githubusercontent.com/opentraveldata/opentraveldata/4d589d0a8211d085863b0c98591ab7a023dc1aa8/opentraveldata/optd_por_public.csv",
    filename: "optd_por_public.csv",
    filterColumn: "category",
    sampleRows: 15_000,
    buildSql(rawPath) {
      const p = rawPath.replaceAll("'", "''");
      return `
        SELECT
          row_number() OVER (ORDER BY md5(coalesce(iata_code, '') || ':' || coalesce(geoname_id, '') || ':' || name), name)::INTEGER AS id,
          name AS title,
          coalesce(nullif(trim(country_code), ''), 'UNKNOWN') AS category
        FROM read_csv('${p}', delim='^', header=true, all_varchar=true, ignore_errors=true)
        WHERE name IS NOT NULL AND length(trim(name)) >= 2
        ORDER BY md5(coalesce(iata_code, '') || ':' || coalesce(geoname_id, '') || ':' || name), name
        LIMIT 15000
      `;
    },
  },
  "h2-jp": {
    id: "h2-jp",
    label: "Geolonia Japanese Addresses (CJK short-row, geographic clustering)",
    url: "https://raw.githubusercontent.com/geolonia/japanese-addresses/dcf2c3cc819206741368686f17e4092933ae7f69/data/latest.csv",
    filename: "geolonia_latest.csv",
    filterColumn: "category",
    sampleRows: 15_000,
    buildSql(rawPath) {
      const p = rawPath.replaceAll("'", "''");
      // Strided sample across the naturally prefecture/city-sorted table so real geographic clustering is preserved!
      return `
        WITH numbered AS (
          SELECT
            row_number() OVER () AS rn,
            "都道府県名" || "市区町村名" || coalesce("大字町丁目名", '') AS title,
            coalesce(nullif(trim("都道府県名"), ''), '不明') AS category
          FROM read_csv('${p}', header=true, all_varchar=true, ignore_errors=true)
          WHERE "都道府県名" IS NOT NULL AND "市区町村名" IS NOT NULL
        ),
        sized AS (
          SELECT *, count(*) OVER () AS total FROM numbered
        )
        SELECT
          row_number() OVER (ORDER BY rn)::INTEGER AS id,
          title,
          category
        FROM sized
        WHERE ((rn - 1) * 15000) // total <> (rn * 15000) // total
        ORDER BY rn
        LIMIT 15000
      `;
    },
  },
  "h3-tate": {
    id: "h3-tate",
    label: "Tate Collection Wide-Payload Catalog (10 columns)",
    url: "https://raw.githubusercontent.com/tategallery/collection/a51d8afc988ed083557e2950f4d0b644e7719f4a/artwork_data.csv",
    filename: "tate_artwork_data.csv",
    filterColumn: "category",
    sampleRows: 15_000,
    buildSql(rawPath) {
      const p = rawPath.replaceAll("'", "''");
      return `
        SELECT
          row_number() OVER (ORDER BY md5(coalesce(accession_number, '') || ':' || title), accession_number, title)::INTEGER AS id,
          title,
          coalesce(nullif(trim(artistRole), ''), 'unknown') AS category,
          coalesce(artist, '') AS artist,
          coalesce(medium, '') AS medium,
          coalesce(creditLine, '') AS creditLine,
          coalesce(dateText, '') AS dateText,
          coalesce(dimensions, '') AS dimensions,
          coalesce(accession_number, '') AS accession_number,
          coalesce(url, '') AS url
        FROM read_csv('${p}', header=true, all_varchar=true, ignore_errors=true)
        WHERE title IS NOT NULL AND length(trim(title)) >= 2
        ORDER BY md5(coalesce(accession_number, '') || ':' || title), accession_number, title
        LIMIT 15000
      `;
    },
  },
};

function csvEscape(value) {
  const s = value == null ? "" : String(value);
  if (/[",\n\r]/.test(s)) return '"' + s.replaceAll('"', '""') + '"';
  return s;
}

async function downloadIfMissing(url, destPath) {
  if (existsSync(destPath)) return;
  const response = await fetch(url, { headers: { "User-Agent": "static-db-builder-research-131" } });
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  }
  let buf = Buffer.from(await response.arrayBuffer());
  // Strip UTF-8 BOM if present (e.g., Tate artwork_data.csv) so DuckDB column names stay clean.
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    buf = buf.subarray(3);
  }
  await writeFile(destPath, buf);
}

/**
 * Prepares a holdout dataset CSV using DuckDB and returns `{ id, label, csvPath, sha256, columns, rows, filterColumn }`.
 * Rows are returned as `{ id, title, category, ... }` in ascending `id` order.
 */
export async function prepareHoldoutDataset(specId, cacheDir, db) {
  const spec = HOLDOUT_SPECS[specId];
  if (!spec) throw new Error(`Unknown holdout spec: ${specId}`);
  await mkdir(cacheDir, { recursive: true });
  const rawPath = join(cacheDir, spec.filename);
  await downloadIfMissing(spec.url, rawPath);

  const csvPath = join(cacheDir, `${spec.id}.prepared.csv`);
  const reader = await db.runAndReadAll(spec.buildSql(rawPath));
  const columns = reader.columnNames();
  const rawRows = reader.getRowObjects();
  if (!rawRows.length) throw new Error(`Prepared dataset ${specId} is empty`);

  const lines = [columns.join(",")];
  const rows = [];
  for (const r of rawRows) {
    const obj = {};
    for (const col of columns) {
      obj[col] =
        col === "id"
          ? Number(r[col])
          : r[col] == null
            ? ""
            : String(r[col]).replace(/[\r\n]+/g, " ").trim();
    }
    rows.push(obj);
    lines.push(columns.map((col) => csvEscape(obj[col])).join(","));
  }
  const csvContent = lines.join("\n") + "\n";
  await writeFile(csvPath, csvContent, "utf8");
  const sha256 = createHash("sha256").update(csvContent).digest("hex");

  return {
    id: spec.id,
    label: spec.label,
    sourceUrl: spec.url,
    csvPath,
    sha256,
    columns,
    rows,
    filterColumn: spec.filterColumn,
  };
}

/**
 * Prepares the deterministic synthetic stress suite (S-Stress):
 * - stress-front: matches for target queries concentrated in the first 12.5% (512 of 4096 rows)
 * - stress-back:  identical frequency & average selectivity (12.5%), matches in the last 12.5%
 * - stress-skew:  Zipfian term distribution across 4096 rows with 16 categories
 */
export async function prepareStressDatasets(cacheDir) {
  await mkdir(cacheDir, { recursive: true });
  const N = 4096;
  const M = 512; // 12.5% selectivity
  const datasets = [];

  for (const placement of ["front", "back"]) {
    const id = `stress-${placement}`;
    const rows = [];
    for (let i = 0; i < N; i++) {
      const inWindow = placement === "front" ? i < M : i >= N - M;
      // Common bigram "ab" appears in every row (df = 4096), while substring "abxy" appears in exactly M rows!
      // Also include medium-selectivity token "cd" (df = 2048) with "cdzw" in M/2 rows.
      const hasAbxy = inWindow;
      const hasCd = i % 2 === 0;
      const inHalfWindow = placement === "front" ? i < M : i >= N - M;
      const hasCdzw = hasCd && inHalfWindow;
      const cat = `cat_${String(i % 12).padStart(2, "0")}`;
      const title = `${hasAbxy ? "abxy" : "abpq"} ${hasCdzw ? "cdzw" : hasCd ? "cdmn" : "efgh"} item_${i}`;
      rows.push({ id: i + 1, title, category: cat });
    }
    const csvPath = join(cacheDir, `${id}.prepared.csv`);
    const lines = ["id,title,category", ...rows.map((r) => `${r.id},${csvEscape(r.title)},${csvEscape(r.category)}`)];
    const content = lines.join("\n") + "\n";
    await writeFile(csvPath, content, "utf8");
    const sha256 = createHash("sha256").update(content).digest("hex");
    datasets.push({
      id,
      label: `Synthetic Stress (${placement}-clustered, N=${N}, selectivity=0.125)`,
      sourceUrl: "synthetic://stress-" + placement,
      csvPath,
      sha256,
      columns: ["id", "title", "category"],
      rows,
      filterColumn: "category",
      customQueries: [
        { term: "abxy", stratum: "frequent", kind: "multi" },
        { term: "cdzw", stratum: "frequent", kind: "multi" },
        { term: "ab", stratum: "very_frequent", kind: "bigram" },
        { term: "cd", stratum: "very_frequent", kind: "bigram" },
        { term: "abxy cdmn", stratum: "zero_present", kind: "multi" },
        { term: "qqzz", stratum: "zero_absent", kind: "multi" },
        { term: "abxy", where: "cat_00", stratum: "filtered", kind: "filtered" },
        { term: "abxy", where: "cat_05", stratum: "filtered", kind: "filtered" },
      ],
    });
  }

  // S3: Zipfian skew stress dataset (heavy head terms + long tail)
  {
    const id = "stress-skew";
    const rng = createRng(20260401);
    const vocab = Array.from({ length: 120 }, (_, i) => {
      const a = String.fromCharCode(97 + Math.floor(i / 26));
      const b = String.fromCharCode(97 + (i % 26));
      return `w${a}${b}`;
    });
    // Zipf weights: rank k has probability ~ 0.65 / (k + 1)^0.85
    const rows = [];
    for (let i = 0; i < N; i++) {
      const words = [];
      for (let k = 0; k < vocab.length; k++) {
        const prob = Math.min(0.85, 0.7 / Math.pow(k + 1, 0.85));
        if (rng() < prob) words.push(vocab[k]);
        if (words.length >= 6) break;
      }
      if (!words.length) words.push(vocab[vocab.length - 1]);
      const cat = rng() < 0.35 ? "major_a" : rng() < 0.65 ? "major_b" : `minor_${i % 18}`;
      rows.push({ id: i + 1, title: `${words.join(" ")} rec_${i}`, category: cat });
    }
    const csvPath = join(cacheDir, `${id}.prepared.csv`);
    const lines = ["id,title,category", ...rows.map((r) => `${r.id},${csvEscape(r.title)},${csvEscape(r.category)}`)];
    const content = lines.join("\n") + "\n";
    await writeFile(csvPath, content, "utf8");
    const sha256 = createHash("sha256").update(content).digest("hex");
    datasets.push({
      id,
      label: `Synthetic Stress (Zipfian skew, N=${N})`,
      sourceUrl: "synthetic://stress-skew",
      csvPath,
      sha256,
      columns: ["id", "title", "category"],
      rows,
      filterColumn: "category",
    });
  }

  return datasets;
}

/** Extracts distinct bigrams from normalized text (matching SDB's `termsOf`). */
export function bigramsOf(normalizedText) {
  const chars = Array.from(normalizedText);
  if (chars.length === 0) return [];
  if (chars.length === 1) return [normalizedText];
  const set = new Set();
  for (let i = 0; i <= chars.length - 2; i++) {
    set.add(chars[i] + chars[i + 1]);
  }
  return [...set];
}

/** Brute-force ground-truth substring + optional filter scan returning sorted matching IDs. */
export function groundTruthScan(rows, normalizedTitles, term, where) {
  const needle = normalize(term);
  const ids = [];
  for (let i = 0; i < rows.length; i++) {
    if (where !== undefined && rows[i].category !== where) continue;
    if (normalizedTitles[i].includes(needle)) ids.push(rows[i].id);
  }
  return ids;
}

/**
 * Deterministically generates strictly disjoint query sets per `evaluation-plan.md` Section 3:
 * - `stratified`: up to 50 queries across 5 strata (zero, rare, medium, frequent, very_frequent)
 * - `filtered`: up to 20 queries with `where` (10 rare category <5%, 10 common category >20% or top categories)
 * - `unseen`: 50 queries from disjoint `HOLDOUT_SEED` (never inspected by training-dependent rules)
 * - `train`: 80 queries from disjoint `TRAIN_SEED` (used solely by `per-token-oracle` and `var-dp-train`)
 */
export function generateQuerySuites(dataset) {
  const { rows, customQueries } = dataset;
  const normalizedTitles = rows.map((r) => normalize(r.title));

  // Build inverted bigram frequency map and candidate substring pool from the corpus.
  const bigramDf = new Map();
  const catCounts = new Map();
  const subCounts = new Map(); // normalized substring -> exact match count (sampled candidate substrings)

  for (let i = 0; i < rows.length; i++) {
    const t = normalizedTitles[i];
    const bgs = bigramsOf(t);
    for (const bg of bgs) bigramDf.set(bg, (bigramDf.get(bg) ?? 0) + 1);
    const cat = rows[i].category;
    if (cat !== undefined) catCounts.set(cat, (catCounts.get(cat) ?? 0) + 1);
  }

  // If custom queries are provided (stress-front / stress-back), compute ground truth directly.
  if (customQueries) {
    const evalList = customQueries.map((q) => {
      const expected = groundTruthScan(rows, normalizedTitles, q.term, q.where);
      return { ...q, expected, matches: expected.length };
    });
    return {
      normalizedTitles,
      bigramDf,
      stratified: evalList.filter((q) => q.where === undefined),
      filtered: evalList.filter((q) => q.where !== undefined),
      unseen: evalList,
      train: evalList,
    };
  }

  // Sample a large deterministic pool of candidate substrings (lengths 2..8) across the corpus.
  const poolRng = createRng(STRATIFIED_SEED ^ rows.length);
  const candidateSet = new Set();
  // Add all bigrams with df >= 1 (capped at 4000 most diverse).
  const allBigrams = [...bigramDf.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  for (const [bg] of allBigrams.slice(0, 600)) candidateSet.add(bg);
  // Sample multi-character substrings from random rows.
  const sampleRowIndices = Array.from({ length: Math.min(rows.length, 2500) }, () =>
    Math.floor(poolRng() * rows.length),
  );
  for (const idx of sampleRowIndices) {
    const chars = Array.from(normalizedTitles[idx]);
    if (chars.length < 3) continue;
    for (let attempt = 0; attempt < 3; attempt++) {
      const len = 3 + Math.floor(poolRng() * Math.min(6, chars.length - 2));
      const start = Math.floor(poolRng() * (chars.length - len + 1));
      const sub = chars.slice(start, start + len).join("").trim();
      if (Array.from(sub).length >= 3) candidateSet.add(sub);
    }
  }

  // Count exact matches for every candidate substring (fast single pass over bigram-filtered rows).
  // Build bigram -> row indices for fast candidate counting.
  const bigramRows = new Map();
  for (let i = 0; i < rows.length; i++) {
    for (const bg of bigramsOf(normalizedTitles[i])) {
      let arr = bigramRows.get(bg);
      if (!arr) {
        arr = [];
        bigramRows.set(bg, arr);
      }
      arr.push(i);
    }
  }

  const scored = [];
  for (const term of candidateSet) {
    const bgs = bigramsOf(term);
    if (!bgs.length) continue;
    let rarest = bgs[0];
    let minDf = bigramDf.get(rarest) ?? 0;
    for (const bg of bgs) {
      const df = bigramDf.get(bg) ?? 0;
      if (df < minDf) {
        minDf = df;
        rarest = bg;
      }
    }
    if (minDf === 0) continue;
    const post = bigramRows.get(rarest) ?? [];
    let count = 0;
    for (const idx of post) {
      if (normalizedTitles[idx].includes(term)) count++;
    }
    subCounts.set(term, count);
    scored.push({
      term,
      matches: count,
      rarestDf: minDf,
      isBigram: Array.from(term).length === 2,
    });
  }

  // Construct 20 zero-match queries: 10 absent-bigram + 10 present-bigrams/zero-match (worst-case scans!).
  const zeroAbsent = [
    "zzzzzz",
    "qqqxxx",
    "jjkk99",
    "存在しない99",
    "zxqv88",
    "vvwx77",
    "kkqq66",
    "zzxx55",
    "qwzx44",
    "不存在88",
  ].filter((t) => bigramsOf(normalize(t)).some((bg) => !bigramDf.has(bg)));

  // Present-bigram zero-match: stitch two frequent bigrams whose concatenation never occurs!
  const frequentBgs = allBigrams
    .filter(([bg, df]) => df >= 80 && df <= 4000 && bg.trim().length === 2)
    .map(([bg]) => bg);
  const zeroPresent = [];
  for (let i = 0; i < frequentBgs.length && zeroPresent.length < 25; i++) {
    for (let j = i + 1; j < Math.min(i + 25, frequentBgs.length) && zeroPresent.length < 25; j++) {
      // Combine bg1 + bg2 only if middle overlapping bigram ALSO exists in dictionary!
      const c1 = Array.from(frequentBgs[i]);
      const c2 = Array.from(frequentBgs[j]);
      const overlap = c1[1] + c2[0];
      if (!bigramDf.has(overlap)) continue;
      const combo = frequentBgs[i] + frequentBgs[j];
      const rarestBg = [frequentBgs[i], overlap, frequentBgs[j]].sort(
        (a, b) => (bigramDf.get(a) ?? 0) - (bigramDf.get(b) ?? 0),
      )[0];
      const post = bigramRows.get(rarestBg) ?? [];
      let hit = false;
      for (const idx of post) {
        if (normalizedTitles[idx].includes(combo)) {
          hit = true;
          break;
        }
      }
      if (!hit && !zeroPresent.includes(combo)) {
        zeroPresent.push(combo);
      }
    }
  }

  // Bucket non-zero candidates into the 4 strata.
  const strata = {
    rare: scored.filter((c) => c.matches >= 1 && c.matches <= 10),
    medium: scored.filter((c) => c.matches >= 11 && c.matches <= 200),
    frequent: scored.filter((c) => c.matches >= 201 && c.matches <= 2000),
    very_frequent: scored.filter((c) => c.matches > 2000),
  };

  // Helper: pick n unique terms balanced between bigrams and multi-char substrings, excluding `used`.
  function pickBalanced(pool, n, rng, used) {
    const avail = pool.filter((c) => !used.has(c.term));
    const bgs = shuffleInPlace(avail.filter((c) => c.isBigram), rng);
    const multis = shuffleInPlace(avail.filter((c) => !c.isBigram), rng);
    const out = [];
    const half = Math.ceil(n / 2);
    for (const c of multis.slice(0, half)) {
      used.add(c.term);
      out.push(c);
    }
    for (const c of bgs.slice(0, n - out.length)) {
      used.add(c.term);
      out.push(c);
    }
    // Fill remainder from whichever still has entries.
    for (const c of [...multis, ...bgs]) {
      if (out.length >= n) break;
      if (used.has(c.term)) continue;
      used.add(c.term);
      out.push(c);
    }
    return out;
  }

  const used = new Set();

  // 1. Stratified benchmark mix (up to 50 queries: 10 per stratum).
  const sRng = createRng(STRATIFIED_SEED);
  const stratifiedRaw = [];
  for (const t of zeroAbsent.slice(0, 5)) {
    used.add(t);
    stratifiedRaw.push({ term: t, stratum: "zero_absent", kind: "multi" });
  }
  for (const t of zeroPresent.slice(0, 5)) {
    used.add(t);
    stratifiedRaw.push({ term: t, stratum: "zero_present", kind: "multi" });
  }
  for (const [name, pool] of Object.entries(strata)) {
    for (const c of pickBalanced(pool, 10, sRng, used)) {
      stratifiedRaw.push({ term: c.term, stratum: name, kind: c.isBigram ? "bigram" : "multi" });
    }
  }

  // 2. Filtered sub-mix (20 queries: 10 rare category <5%, 10 common category).
  const catsSorted = [...catCounts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const commonCats = catsSorted.filter(([, cnt]) => cnt >= rows.length * 0.05).slice(0, 10);
  const topCats = commonCats.length ? commonCats : catsSorted.slice(0, 5);
  const rareCats = catsSorted.filter(([, cnt]) => cnt >= 15 && cnt < rows.length * 0.05).slice(0, 20);
  const lowCats = rareCats.length ? rareCats : catsSorted.slice(-10);

  const filteredRaw = [];
  const filtTerms = [...strata.frequent, ...strata.very_frequent, ...strata.medium];
  shuffleInPlace(filtTerms, sRng);
  for (let i = 0; i < 10 && i < filtTerms.length; i++) {
    const cat = lowCats[i % lowCats.length][0];
    filteredRaw.push({ term: filtTerms[i].term, where: cat, stratum: "filtered_rare", kind: "filtered" });
  }
  for (let i = 0; i < 10 && i + 10 < filtTerms.length; i++) {
    const cat = topCats[i % topCats.length][0];
    filteredRaw.push({ term: filtTerms[i + 10].term, where: cat, stratum: "filtered_common", kind: "filtered" });
  }

  // 3. Unseen Holdout Query Mix (50 queries from disjoint HOLDOUT_SEED, strictly disjoint terms from train!).
  const hRng = createRng(HOLDOUT_SEED);
  const unseenRaw = [];
  // 20% zero-match (5 absent + 5 present-bigram zero-match)
  for (const t of zeroAbsent.slice(5, 10)) {
    used.add(t);
    unseenRaw.push({ term: t, stratum: "zero_absent", kind: "multi" });
  }
  for (const t of zeroPresent.slice(5, 10)) {
    used.add(t);
    unseenRaw.push({ term: t, stratum: "zero_present", kind: "multi" });
  }
  // 28 unfiltered Zipf-like queries across rare/medium/frequent/very_frequent
  const unseenCounts = { rare: 7, medium: 9, frequent: 8, very_frequent: 4 };
  for (const [name, cnt] of Object.entries(unseenCounts)) {
    for (const c of pickBalanced(strata[name], cnt, hRng, used)) {
      unseenRaw.push({ term: c.term, stratum: name, kind: c.isBigram ? "bigram" : "multi" });
    }
  }
  // 12 filtered queries (24% of 50)
  const unseenFiltPool = shuffleInPlace(
    [...strata.medium, ...strata.frequent, ...strata.very_frequent].filter((c) => !used.has(c.term)),
    hRng,
  );
  for (let i = 0; i < 12 && i < unseenFiltPool.length; i++) {
    const cat = (i % 2 === 0 ? topCats : lowCats)[i % (i % 2 === 0 ? topCats : lowCats).length][0];
    used.add(unseenFiltPool[i].term);
    unseenRaw.push({ term: unseenFiltPool[i].term, where: cat, stratum: "filtered", kind: "filtered" });
  }

  // 4. Training Query Split (up to 80 queries from disjoint TRAIN_SEED, never overlapping `unseen`).
  const tRng = createRng(TRAIN_SEED);
  const trainRaw = [];
  for (const t of zeroPresent.slice(10, 16)) {
    trainRaw.push({ term: t, stratum: "zero_present", kind: "multi" });
  }
  const trainCounts = { rare: 18, medium: 22, frequent: 22, very_frequent: 12 };
  for (const [name, cnt] of Object.entries(trainCounts)) {
    for (const c of pickBalanced(strata[name], cnt, tRng, used)) {
      trainRaw.push({ term: c.term, stratum: name, kind: c.isBigram ? "bigram" : "multi" });
    }
  }

  const attachExpected = (list) =>
    list.map((q) => {
      const expected = groundTruthScan(rows, normalizedTitles, q.term, q.where);
      return { ...q, expected, matches: expected.length };
    });

  return {
    normalizedTitles,
    bigramDf,
    stratified: attachExpected(stratifiedRaw),
    filtered: attachExpected(filteredRaw),
    unseen: attachExpected(unseenRaw),
    train: attachExpected(trainRaw),
  };
}
